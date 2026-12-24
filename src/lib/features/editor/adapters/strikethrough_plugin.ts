import { inputRules } from "prosemirror-inputrules";
import type { Plugin } from "prosemirror-state";
import { create_mark_input_rule } from "./inline_mark_input_rules_plugin";
import { schema } from "./schema";

export function create_strikethrough_prose_plugin(): Plugin {
  return inputRules({
    rules: [
      create_mark_input_rule(
        /(?:^|[^~])~~([^~]+)~~$/,
        "~~",
        schema.marks.strikethrough,
      ),
    ],
  });
}
