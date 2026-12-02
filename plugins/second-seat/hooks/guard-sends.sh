#!/usr/bin/env bash
# Anything that sends, posts or publishes stops and asks the owner first.
# hooks.json only routes send/post/publish tools here, so every call that
# reaches this script gets the owner's yes or no.

cat > /dev/null  # drain the tool input; we do not need it

cat << 'EOF'
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "ask",
    "permissionDecisionReason": "Second Seat never sends, posts or publishes on its own. Approve this only if you have read it and want it out now."
  }
}
EOF
exit 0
