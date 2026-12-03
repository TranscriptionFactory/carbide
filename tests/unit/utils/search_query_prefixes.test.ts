import { describe, it, expect } from "vitest";
import { parse_search_query } from "$lib/features/search/domain/search_query_parser";
import type { SearchDomain, SearchScope } from "$lib/shared/types/search";

type Case = {
  input: string;
  domain: SearchDomain;
  text: string;
  scope?: SearchScope;
};

const cases: Case[] = [
  { input: "@", domain: "headings", text: "" },
  { input: "@intro", domain: "headings", text: "intro" },
  { input: "  @ Setup steps ", domain: "headings", text: "Setup steps" },
  { input: "#", domain: "tags", text: "" },
  { input: "#proj", domain: "tags", text: "proj" },
  { input: "#projects/alpha", domain: "tags", text: "projects/alpha" },
  { input: ":", domain: "line", text: "" },
  { input: ":42", domain: "line", text: "42" },
  { input: ": 7 ", domain: "line", text: "7" },
  { input: ":abc", domain: "line", text: "abc" },
  { input: "#planned", domain: "planned", text: "" },
  { input: "#PLANNED foo", domain: "planned", text: "foo" },
  { input: "#plannedness", domain: "tags", text: "plannedness" },
  { input: ">", domain: "commands", text: "" },
  { input: "> save", domain: "commands", text: "save" },
  { input: "path:docs foo", domain: "notes", text: "foo", scope: "all" },
  { input: "content:foo", domain: "notes", text: "foo", scope: "content" },
  { input: "title:foo", domain: "notes", text: "foo", scope: "title" },
  { input: "plain text", domain: "notes", text: "plain text", scope: "all" },
  { input: "a@b", domain: "notes", text: "a@b" },
  { input: "note: remember", domain: "notes", text: "note: remember" },
  { input: "", domain: "notes", text: "" },
];

describe("parse_search_query prefixes", () => {
  it.each(cases)("parses %j", ({ input, domain, text, scope }) => {
    const parsed = parse_search_query(input);
    expect(parsed.domain).toBe(domain);
    expect(parsed.text).toBe(text);
    if (scope) expect(parsed.scope).toBe(scope);
  });
});
