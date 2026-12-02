#!/usr/bin/env bash
# Loads the advisor persona and the owner's brain into every session.
# Plain stdout from a SessionStart hook is added to Claude's context.

ROOT="${CLAUDE_PLUGIN_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
PROJECT="${CLAUDE_PROJECT_DIR:-$PWD}"

# Brain lives in the open folder if it has one, otherwise in ~/SecondSeat/brain.
if [ -d "$PROJECT/brain" ] && [ -f "$PROJECT/brain/business.md" ]; then
  BRAIN="$PROJECT/brain"
else
  BRAIN="$HOME/SecondSeat/brain"
fi

cat "$ROOT/persona.md"
echo
echo "## Where things live"
echo "Brain folder: $BRAIN"
echo "Plugin folder: $ROOT (brain templates are in templates/brain)"
echo "Today: $(date '+%A %-d %B %Y')"
echo

if [ -f "$BRAIN/business.md" ]; then
  echo "## The owner's brain (read this before answering)"
  # Cap what we load so a huge file cannot flood the session.
  for f in business.md offers.md voice.md numbers.md decisions.md; do
    if [ -f "$BRAIN/$f" ]; then
      echo
      echo "### $f"
      head -c 12000 "$BRAIN/$f"
      echo
    fi
  done
  # Any extra notes the owner added.
  for f in "$BRAIN"/*.md; do
    name="$(basename "$f")"
    case "$name" in business.md|offers.md|voice.md|numbers.md|decisions.md) continue ;; esac
    [ -f "$f" ] || continue
    echo
    echo "### $name"
    head -c 6000 "$f"
    echo
  done
else
  echo "## No brain yet"
  echo "The owner has not run setup. In your first reply, after answering, add one line offering it: \"Want me to learn your business? Type /second-seat:setup, it takes about 15 minutes.\""
fi

exit 0
