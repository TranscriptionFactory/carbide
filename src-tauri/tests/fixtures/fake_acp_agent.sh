#!/bin/sh
# A scripted ACP agent. Usage: fake_acp_agent.sh <mode> <log>
# Appends each line it receives to <log> and writes its pid to <log>.pid.
mode=$1
log=$2
echo $$ >"$log.pid"

id_of() {
  id=${1#*\"id\":}
  id=${id%%[,\}]*}
}
result() { printf '{"jsonrpc":"2.0","id":%s,"result":%s}\n' "$1" "$2"; }
failure() { printf '{"jsonrpc":"2.0","id":%s,"error":{"code":%s,"message":"%s"}}\n' "$1" "$2" "$3"; }
update() { printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":%s}}\n' "$1"; }
say() { update "{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"$1\"}}"; }
ask() {
  printf '{"jsonrpc":"2.0","id":"%s","method":"session/request_permission","params":{"sessionId":"s1","toolCall":{"toolCallId":"%s","title":"Edit note","kind":"edit"},"options":[{"optionId":"yes","name":"Allow","kind":"allow_once"}]}}\n' "$1" "$1"
}

# Carbide's own tool, in a call that states an input before the request does.
call_note() {
  update "{\"sessionUpdate\":\"$1\",\"toolCallId\":\"n1\",\"title\":\"mcp__carbide__update_note\",\"kind\":\"other\",\"status\":\"pending\"$2}"
}
ask_note() {
  printf '{"jsonrpc":"2.0","id":"n1","method":"session/request_permission","params":{"sessionId":"s1","toolCall":{"toolCallId":"n1","title":"mcp__carbide__update_note","kind":"other"%s},"options":[{"optionId":"yes","name":"Allow","kind":"allow_once"}]}}\n' "$1"
}
NOTE_A=',"rawInput":{"path":"a.md","content":"x"}'
NOTE_B=',"rawInput":{"path":"b.md","content":"x"}'

# The request of claude-agent-acp for its ExitPlanMode tool.
ask_plan() {
  printf '{"jsonrpc":"2.0","id":"plan-1","method":"session/request_permission","params":{"sessionId":"s1","toolCall":{"toolCallId":"plan-1","title":"Ready to code?","kind":"switch_mode","rawInput":{"plan":"1. Tidy"},"content":[{"type":"content","content":{"type":"text","text":"1. Tidy"}}]},"options":[{"optionId":"auto","name":"Yes, and use \\"auto\\" mode","kind":"allow_always"},{"optionId":"acceptEdits","name":"Yes, and auto-accept edits","kind":"allow_always"},{"optionId":"default","name":"Yes, and manually approve edits","kind":"allow_once"},{"optionId":"plan","name":"No, keep planning","kind":"reject_once"}]}}\n'
}

explode() {
  echo "adapter exploded" >&2
  exit 3
}

on_initialize() {
  case $mode in
  exit_at_start)
    echo "adapter exploded" >&2
    exit 3
    ;;
  mute_at_start) ;;
  speaks_version_*) result "$1" "{\"protocolVersion\":${mode#speaks_version_},\"agentCapabilities\":{}}" ;;
  resume | resume_*) result "$1" '{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"sessionCapabilities":{"resume":{}}}}' ;;
  load) result "$1" '{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}' ;;
  *) result "$1" '{"protocolVersion":1,"agentCapabilities":{}}' ;;
  esac
}

on_new_session() {
  case $mode in
  auth_required) failure "$1" -32000 "Authentication required" ;;
  resume_exit_new_exit)
    [ "$(grep -c '"method":"session/new"' "$log")" -eq 2 ] && explode
    result "$1" '{"sessionId":"s1"}'
    ;;
  *) result "$1" '{"sessionId":"s1"}' ;;
  esac
}

on_continue_session() {
  case $mode in
  resume_refused) failure "$1" -32002 "Resource not found" ;;
  resume_auth_required) failure "$1" -32000 "Authentication required" ;;
  resume_mute) ;;
  resume_exit | resume_exit_new_exit) explode ;;
  resume_exit_once)
    [ "$(grep -c '"method":"session/resume"' "$log")" -eq 1 ] && explode
    result "$1" '{}'
    ;;
  resume_slow)
    sleep 1
    result "$1" '{}'
    ;;
  load)
    say "replayed answer"
    update '{"sessionUpdate":"tool_call","toolCallId":"old","title":"Old call","kind":"edit","status":"in_progress"}'
    result "$1" '{}'
    ;;
  *) result "$1" '{}' ;;
  esac
}

prompts=0
on_prompt() {
  prompts=$((prompts + 1))
  prompt=$1
  case $mode in
  refuse_first_prompt)
    if [ $prompts -eq 1 ]; then
      failure "$prompt" -32000 "Authentication required"
    else
      result "$prompt" '{"stopReason":"end_turn"}'
    fi
    ;;
  stops_with_*)
    say hello
    result "$prompt" "{\"stopReason\":\"${mode#stops_with_}\"}"
    ;;
  plan) ask_plan ;;
  note_ask_states_nothing)
    call_note tool_call "$NOTE_A"
    ask_note ''
    ;;
  note_ask_states_null)
    call_note tool_call "$NOTE_A"
    ask_note ',"rawInput":null'
    ;;
  note_ask_states_empty)
    call_note tool_call "$NOTE_A"
    ask_note ',"rawInput":{}'
    ;;
  note_update_states_input)
    call_note tool_call ',"rawInput":{}'
    call_note tool_call_update "$NOTE_A"
    call_note tool_call_update ',"rawInput":{}'
    ask_note ''
    ;;
  note_ask_states_other)
    call_note tool_call "$NOTE_B"
    ask_note "$NOTE_A"
    ;;
  note_input_is_never_stated)
    call_note tool_call ''
    ask_note ''
    ;;
  finish | load | resume | resume_*)
    say hello
    result "$prompt" '{"stopReason":"end_turn"}'
    ;;
  tool_call) update '{"sessionUpdate":"tool_call","toolCallId":"t1","title":"Edit note","kind":"edit","status":"in_progress"}' ;;
  two_asks)
    ask ask-1
    ask ask-2
    ;;
  ask_then_finish)
    ask ask-1
    say hello
    result "$prompt" '{"stopReason":"end_turn"}'
    ;;
  exit_in_turn)
    echo "adapter exploded" >&2
    exit 3
    ;;
  clean_exit_in_turn) exit 0 ;;
  esac
}

on_cancel() {
  case $mode in
  ignore_cancel) ;;
  ask_after_cancel) ask late-1 ;;
  two_asks) ;;
  fail_on_cancel) failure "$prompt" -32603 "The operation was aborted" ;;
  end_turn_on_cancel) result "$prompt" '{"stopReason":"end_turn"}' ;;
  *) result "$prompt" '{"stopReason":"cancelled"}' ;;
  esac
}

answers=0
on_permission_answer() {
  answers=$((answers + 1))
  case $mode in
  ask_after_cancel) result "$prompt" '{"stopReason":"cancelled"}' ;;
  plan | note_*) result "$prompt" '{"stopReason":"end_turn"}' ;;
  two_asks) [ $answers -eq 2 ] && result "$prompt" '{"stopReason":"cancelled"}' ;;
  esac
}

while IFS= read -r line; do
  printf '%s\n' "$line" >>"$log"
  id_of "$line"
  case $line in
  *'"method":"initialize"'*) on_initialize "$id" ;;
  *'"method":"session/new"'*) on_new_session "$id" ;;
  *'"method":"session/resume"'* | *'"method":"session/load"'*) on_continue_session "$id" ;;
  *'"method":"session/prompt"'*) on_prompt "$id" ;;
  *'"method":"session/cancel"'*) on_cancel ;;
  *'"outcome"'*) on_permission_answer ;;
  esac
done
