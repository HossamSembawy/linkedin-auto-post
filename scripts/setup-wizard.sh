#!/usr/bin/env bash
# Setup wizard: walks you through the steps only you can do (accounts and keys), and writes them to .env.
# Run it with:  npm run setup      (needs bash, node and curl; on Windows use Git Bash)
# It is safe to stop and run again: it remembers what you already entered.
#
# This wizard never asks you to pay for anything. Every service used here has a free tier that needs no card.
set -u

cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1 # always work in the project folder, wherever it is run from
ENV_FILE=".env"
touch "$ENV_FILE"
trap 'rm -f "$ENV_FILE.tmp"' EXIT

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
say() { printf '%s\n' "$*"; }
pause() { read -r -p "Press Enter when done... " _ || exit 1; }

# Pasted values can carry a Windows carriage return or stray spaces; strip them.
trim() {
  local v="${1//$'\r'/}"
  v="${v#"${v%%[![:space:]]*}"}"
  printf '%s' "${v%"${v##*[![:space:]]}"}"
}

current() { grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2-; }

save() {
  local name="$1" value="$2"
  grep -vE "^${name}=" "$ENV_FILE" > "$ENV_FILE.tmp" || true
  printf '%s=%s\n' "$name" "$value" >> "$ENV_FILE.tmp"
  mv "$ENV_FILE.tmp" "$ENV_FILE"
}

# ask NAME "what to paste" [secret] [validation regex] [what a valid value looks like]
ask() {
  local name="$1" prompt="$2" secret="${3:-}" pattern="${4:-.}" hint="${5:-a value}" old value
  old="$(current "$name")"
  while true; do
    if [ -n "$old" ]; then
      say "$name is already set. Press Enter to keep it, or paste a new value."
    fi
    if [ "$secret" = "secret" ]; then
      read -r -s -p "$prompt: " value || exit 1; echo
    else
      read -r -p "$prompt: " value || exit 1
    fi
    value="$(trim "$value")"
    [ -z "$value" ] && value="$old"
    if [ -n "$value" ] && printf '%s' "$value" | grep -Eq "$pattern"; then
      save "$name" "$value"
      return
    fi
    say "That does not look right: expected $hint. Try again."
  done
}

# generate NAME "node expression that prints a value"
generate() {
  if [ -n "$(current "$1")" ]; then
    say "$1 already generated."
  else
    save "$1" "$(node -e "$2")"
    say "$1 generated for you."
  fi
}

bold "Setup wizard for linkedin-auto-post"
say "This wizard never asks you to pay for anything. Every service below has a free tier."
say "Where a site offers an optional card or paid plan, skip it. Keep every value private: they are saved only in .env on this computer (it is git-ignored)."
say ""
say "You will need accounts for: Neon, Render, LinkedIn, Telegram, GitHub, Anthropic and cron-job.org."
pause

# ---------------------------------------------------------------------------------------------
bold "Step 1 of 9: Neon (the free Postgres database)"
say "1. Go to https://neon.tech and sign up with the free plan."
say "2. Create a project (any name). Open it and click 'Connect'."
say "3. Copy the connection string. It starts with postgresql://"
ask DATABASE_URL "Paste the Neon connection string" secret '^postgres(ql)?://' "a string starting with postgresql://"

# ---------------------------------------------------------------------------------------------
bold "Step 2 of 9: Render (hosts the app, free web service)"
say "1. Go to https://render.com and sign up. Pick the free options throughout."
say "2. Push this repo to your own GitHub account (private is fine) and connect GitHub to Render."
say "3. New > Blueprint > choose your repo. Render reads render.yaml and creates a free web service."
say "   Skip Render's optional card prompt if you see one: the free web service does not need a card."
say "4. Render asks for every secret value straight away, before you have them. Type the word later into each box."
say "   The first start will fail because the values are missing: that is expected, and step 8 fixes it."
say "5. Note the service URL shown at the top (like https://linkedin-auto-post-abcd.onrender.com)."
ask BASE_URL "Paste the service URL, with no trailing slash" "" '^https://[^/ ]+$' "an https:// address with no trailing slash"

# ---------------------------------------------------------------------------------------------
bold "Step 3 of 9: LinkedIn developer app"
BASE="$(current BASE_URL)"
say "1. Go to https://www.linkedin.com/developers/apps and click 'Create app'."
say "2. LinkedIn requires a Company Page for every app. Create a placeholder page (any name, e.g. your own) and choose it."
say "3. On the app's 'Products' tab, request BOTH: 'Sign In with LinkedIn using OpenID Connect' and 'Share on LinkedIn'."
say "4. On the 'Auth' tab, add this exact Authorized redirect URL:"
say "     $BASE/auth/linkedin/callback"
say "5. On the same tab, copy the Client ID and the Primary Client Secret."
ask LINKEDIN_CLIENT_ID "Client ID" "" '^[A-Za-z0-9]{8,}$' "letters and digits"
ask LINKEDIN_CLIENT_SECRET "Client Secret" secret '^[A-Za-z0-9=_./+-]{8,}$' "the secret LinkedIn shows"
say ""
say "Your own LinkedIn member ID is found after the first deploy (step 8). For now we use a placeholder."
[ -z "$(current OWNER_LINKEDIN_SUB)" ] && save OWNER_LINKEDIN_SUB "set-me-after-first-sign-in-attempt"

# ---------------------------------------------------------------------------------------------
bold "Step 4 of 9: Telegram bot (notifications to your phone)"
say "1. In Telegram, open a chat with @BotFather and send /newbot. Follow the prompts."
say "2. BotFather replies with a token like 123456789:ABC... Copy it."
ask TELEGRAM_BOT_TOKEN "Bot token" secret '^[0-9]{6,}:[A-Za-z0-9_-]{20,}$' "digits, a colon, then letters and digits"
say "3. Open a chat with your new bot and send it any message (for example: hi)."
pause
chat_id=""
updates="$(curl -fsS "https://api.telegram.org/bot$(current TELEGRAM_BOT_TOKEN)/getUpdates" 2>/dev/null || true)"
if [ -n "$updates" ]; then
  chat_id="$(printf '%s' "$updates" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const r=JSON.parse(s).result;const m=r.map(u=>u.message&&u.message.chat&&u.message.chat.id).filter(Boolean).pop();if(m)console.log(m)}catch{}})')"
fi
if [ -n "$chat_id" ]; then
  say "Found your chat ID: $chat_id"
  save TELEGRAM_CHAT_ID "$chat_id"
else
  say "Could not find it automatically. Open https://api.telegram.org/bot<your token>/getUpdates in a browser and look for \"chat\":{\"id\": ... }"
  ask TELEGRAM_CHAT_ID "Your chat ID" "" '^-?[0-9]+$' "a number"
fi

# ---------------------------------------------------------------------------------------------
bold "Step 5 of 9: GitHub read-only token (for the Wednesday hs.dhikr post)"
say "1. Go to https://github.com/settings/personal-access-tokens/new (a fine-grained token)."
say "2. Repository access: 'Only select repositories' > your private hs-dhikr repository."
say "3. Permissions > Repository permissions > Contents: Read-only. Nothing else."
say "4. Generate the token and copy it."
ask GITHUB_TOKEN "Token" secret '^(github_pat_|ghp_)[A-Za-z0-9_]+$' "a token starting with github_pat_"
ask HS_DHIKR_REPO "The repository as owner/name (for example yourname/hs-dhikr)" "" '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' "owner/name"

# ---------------------------------------------------------------------------------------------
bold "Step 6 of 9: Claude API key (Anthropic)"
say "1. Go to https://console.anthropic.com and create an API key."
say "2. The app cannot write drafts without API credit. Add credit yourself in the Anthropic console, if and when you choose:"
say "   this wizard never asks you to pay and the app never does it for you. A few dollars lasts a long time at two drafts a week."
ask ANTHROPIC_API_KEY "API key" secret '^sk-ant-' "a key starting with sk-ant-"

# ---------------------------------------------------------------------------------------------
bold "Step 7 of 9: Secrets generated for you"
generate TICK_SECRET 'console.log(require("crypto").randomBytes(24).toString("hex"))'
generate SESSION_SECRET 'console.log(require("crypto").randomBytes(32).toString("hex"))'
generate TOKEN_ENCRYPTION_KEY 'console.log(require("crypto").randomBytes(32).toString("base64"))'

# ---------------------------------------------------------------------------------------------
bold "Step 8 of 9: Put it all online"
say "1. In Render, open your service > Environment. Use 'Add from .env' and paste the contents of the .env file in this folder"
say "   (or add each variable by hand). Save: Render redeploys, and the database tables are created on start."
say "2. Wait until the deploy shows 'Live', then run the post-deploy check (it needs no secrets):"
say "     npm run smoke -- $BASE"
pause
say ""
say "3. Find your LinkedIn member ID. Open $BASE and click 'Sign in with LinkedIn'."
say "   You will see 'This LinkedIn account is not allowed'. That is expected the first time."
say "   In Render > Logs look for: rejected LinkedIn sign-in from member ID <something>"
say "   Copy that ID. (If you never see that line, LinkedIn is probably still reviewing the app's products: check the Products tab.)"
read -r -p "Member ID: " member_id || exit 1
member_id="$(trim "$member_id")"
if [ -n "$member_id" ]; then
  save OWNER_LINKEDIN_SUB "$member_id"
  say "Saved to your local .env. In Render > Environment, change OWNER_LINKEDIN_SUB to this value (Add from .env would overwrite everything, which is fine too) and save. Then sign in again: you should reach the dashboard."
fi

bold "Step 9 of 9: cron-job.org (the free scheduler that wakes the app)"
say "1. Go to https://cron-job.org and sign up (free)."
say "2. Create a cron job:"
say "     URL:      $BASE/cron/tick"
say "     Schedule: every 15 minutes"
say "     Advanced > Request method: POST"
say "     Advanced > Headers: add   x-cron-secret   with this value:"
say "     $(current TICK_SECRET)"
say "3. Save it, then use 'Test run': it should show a success status (202)."
say ""
say "Done. Open $BASE, sign in, and your first week of drafts will appear after the next Friday 18:00 Cairo time."
say "Add topics and your writing samples under Topics and Settings in the dashboard."
