#!/usr/bin/env bash
# Rename the product everywhere in one step.
# Usage: ./rename.sh "New Name" new-slug NewFolder
#   "New Name"  display name, for example "Crew Chief"
#   new-slug    lowercase plugin and command prefix, for example crew-chief
#   NewFolder   brain folder in the owner's home, for example CrewChief
set -euo pipefail

if [ $# -ne 3 ]; then
  echo "Usage: ./rename.sh \"New Name\" new-slug NewFolder"
  exit 2
fi

NAME="$1"; SLUG="$2"; FOLDER="$3"
cd "$(dirname "$0")"

files=$(grep -rl -e "Second Seat" -e "second-seat" -e "SecondSeat" --include="*.md" --include="*.json" --include="*.sh" . | grep -v "^./rename.sh$")
for f in $files; do
  sed -i '' -e "s/Second Seat/$NAME/g" -e "s/second-seat/$SLUG/g" -e "s/SecondSeat/$FOLDER/g" "$f"
done

if [ -d "plugins/second-seat" ] && [ "$SLUG" != "second-seat" ]; then
  mv "plugins/second-seat" "plugins/$SLUG"
fi

echo "Renamed to $NAME ($SLUG). Brain folder is now ~/$FOLDER/brain."
grep -rn -e "Second Seat" -e "second-seat" -e "SecondSeat" . | grep -v "^./rename.sh" || echo "No old name left."
