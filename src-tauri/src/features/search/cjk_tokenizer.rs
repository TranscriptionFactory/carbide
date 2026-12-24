//! The FTS5 tokenizer `cjk_unicode61`: `unicode61`, except that each Chinese or
//! Japanese character is a token of its own. These scripts put no spaces between
//! words, so `unicode61` alone makes one token of a whole clause and finds a word
//! only at its start. The query goes through the same tokenizer, which makes a
//! word a phrase of its characters. The token offsets point into the original
//! text, so snippets and highlights need no special case.

use rusqlite::{ffi, Connection};
use std::ffi::{c_char, c_int, c_void, CStr};
use std::ops::Range;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr;

pub(crate) const TOKENIZER_NAME: &str = "cjk_unicode61";
const TOKENIZER_NAME_C: &CStr = c"cjk_unicode61";

type EmitToken = Option<
    unsafe extern "C" fn(*mut c_void, c_int, *const c_char, c_int, c_int, c_int) -> c_int,
>;

struct Tokenizer {
    unicode61: ffi::fts5_tokenizer,
    instance: *mut ffi::Fts5Tokenizer,
}

struct ShiftedOutput {
    context: *mut c_void,
    emit: unsafe extern "C" fn(*mut c_void, c_int, *const c_char, c_int, c_int, c_int) -> c_int,
    shift: c_int,
}

/// Makes the tokenizer known to `conn`. SQLite keeps tokenizers per connection,
/// so each connection that reads or writes `notes_fts` needs this call first.
pub(crate) fn register(conn: &Connection) -> Result<(), String> {
    // SAFETY: the handle is live for the borrow of `conn`. FTS5 owns `api`, which
    // lives as long as the connection, so it is a valid context for `create`.
    let code = unsafe {
        let api = fts5_api(conn.handle())?;
        let mut methods = ffi::fts5_tokenizer {
            xCreate: Some(create),
            xDelete: Some(delete),
            xTokenize: Some(tokenize),
        };
        let create_tokenizer =
            (*api).xCreateTokenizer.ok_or("FTS5 cannot register a tokenizer")?;
        create_tokenizer(api, TOKENIZER_NAME_C.as_ptr(), api.cast(), &mut methods, None)
    };
    match code {
        ffi::SQLITE_OK => Ok(()),
        code => Err(format!("register tokenizer {TOKENIZER_NAME}: SQLite error {code}")),
    }
}

unsafe fn fts5_api(db: *mut ffi::sqlite3) -> Result<*mut ffi::fts5_api, String> {
    let mut api: *mut ffi::fts5_api = ptr::null_mut();
    let mut stmt = ptr::null_mut();
    let sql = c"SELECT fts5(?1)";
    let mut code = ffi::sqlite3_prepare_v2(db, sql.as_ptr(), -1, &mut stmt, ptr::null_mut());
    if code == ffi::SQLITE_OK {
        let target = ptr::from_mut(&mut api).cast();
        ffi::sqlite3_bind_pointer(stmt, 1, target, c"fts5_api_ptr".as_ptr(), None);
        ffi::sqlite3_step(stmt);
        code = ffi::sqlite3_finalize(stmt);
    }
    if api.is_null() {
        return Err(format!("FTS5 is not available: SQLite error {code}"));
    }
    Ok(api)
}

unsafe extern "C" fn create(
    api: *mut c_void,
    args: *mut *const c_char,
    arg_count: c_int,
    out: *mut *mut ffi::Fts5Tokenizer,
) -> c_int {
    let api: *mut ffi::fts5_api = api.cast();
    let Some(find) = (*api).xFindTokenizer else {
        return ffi::SQLITE_ERROR;
    };
    let mut unicode61 = ffi::fts5_tokenizer { xCreate: None, xDelete: None, xTokenize: None };
    let mut context = ptr::null_mut();
    let code = find(api, c"unicode61".as_ptr(), &mut context, &mut unicode61);
    if code != ffi::SQLITE_OK {
        return code;
    }
    let Some(create_unicode61) = unicode61.xCreate else {
        return ffi::SQLITE_ERROR;
    };
    let mut instance = ptr::null_mut();
    let code = create_unicode61(context, args, arg_count, &mut instance);
    if code == ffi::SQLITE_OK {
        *out = Box::into_raw(Box::new(Tokenizer { unicode61, instance })).cast();
    }
    code
}

unsafe extern "C" fn delete(tokenizer: *mut ffi::Fts5Tokenizer) {
    if tokenizer.is_null() {
        return;
    }
    let tokenizer = Box::from_raw(tokenizer.cast::<Tokenizer>());
    if let Some(delete_unicode61) = tokenizer.unicode61.xDelete {
        delete_unicode61(tokenizer.instance);
    }
}

unsafe extern "C" fn tokenize(
    tokenizer: *mut ffi::Fts5Tokenizer,
    context: *mut c_void,
    flags: c_int,
    text: *const c_char,
    text_len: c_int,
    emit: EmitToken,
) -> c_int {
    let Some(emit) = emit else {
        return ffi::SQLITE_MISUSE;
    };
    let bytes = match usize::try_from(text_len) {
        Ok(len) if len > 0 && !text.is_null() => std::slice::from_raw_parts(text.cast(), len),
        _ => return ffi::SQLITE_OK,
    };
    let tokenizer = &*tokenizer.cast::<Tokenizer>();
    let mut output = ShiftedOutput { context, emit, shift: 0 };
    catch_unwind(AssertUnwindSafe(|| tokenizer.tokenize(bytes, flags, &mut output)))
        .unwrap_or(ffi::SQLITE_ERROR)
}

unsafe extern "C" fn emit_shifted(
    output: *mut c_void,
    flags: c_int,
    token: *const c_char,
    token_len: c_int,
    start: c_int,
    end: c_int,
) -> c_int {
    let output = &*output.cast::<ShiftedOutput>();
    (output.emit)(output.context, flags, token, token_len, start + output.shift, end + output.shift)
}

impl Tokenizer {
    unsafe fn tokenize(&self, bytes: &[u8], flags: c_int, output: &mut ShiftedOutput) -> c_int {
        // `unicode61` accepts invalid UTF-8, so such text keeps its rules.
        let Ok(text) = std::str::from_utf8(bytes) else {
            return self.run_unicode61(bytes, 0..bytes.len(), flags, output);
        };
        let mut other_start = 0;
        for (start, c) in text.char_indices().filter(|(_, c)| is_cjk(*c)) {
            let end = start + c.len_utf8();
            let code = self.run_unicode61(bytes, other_start..start, flags, output);
            if code != ffi::SQLITE_OK {
                return code;
            }
            let token = bytes[start..end].as_ptr().cast();
            let len = c.len_utf8() as c_int;
            let code = (output.emit)(output.context, 0, token, len, start as c_int, end as c_int);
            if code != ffi::SQLITE_OK {
                return code;
            }
            other_start = end;
        }
        self.run_unicode61(bytes, other_start..bytes.len(), flags, output)
    }

    unsafe fn run_unicode61(
        &self,
        bytes: &[u8],
        range: Range<usize>,
        flags: c_int,
        output: &mut ShiftedOutput,
    ) -> c_int {
        if range.is_empty() {
            return ffi::SQLITE_OK;
        }
        let Some(tokenize_unicode61) = self.unicode61.xTokenize else {
            return ffi::SQLITE_ERROR;
        };
        output.shift = range.start as c_int;
        let part = &bytes[range];
        tokenize_unicode61(
            self.instance,
            ptr::from_mut(output).cast(),
            flags,
            part.as_ptr().cast(),
            part.len() as c_int,
            Some(emit_shifted),
        )
    }
}

/// Letters of the scripts that put no spaces between words. Korean does, so
/// Hangul stays with `unicode61`.
pub(crate) fn is_cjk(c: char) -> bool {
    matches!(
        c,
        '\u{3005}'..='\u{3007}'
            | '\u{3041}'..='\u{3096}'
            | '\u{309D}'..='\u{309F}'
            | '\u{30A1}'..='\u{30FA}'
            | '\u{30FC}'..='\u{30FF}'
            | '\u{31F0}'..='\u{31FF}'
            | '\u{3400}'..='\u{4DBF}'
            | '\u{4E00}'..='\u{9FFF}'
            | '\u{F900}'..='\u{FAFF}'
            | '\u{FF66}'..='\u{FF9F}'
            | '\u{20000}'..='\u{3FFFF}'
    )
}
