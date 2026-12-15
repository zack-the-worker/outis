<p align="center"><b>English</b> · <a href="README.vi.md">Tiếng Việt</a></p> <!-- lang-exempt: name of the Vietnamese edition -->

# Outis

**Many separate browsers on one computer, and an AI that can use them for you.**

<p align="center">
  <a href="docs/media/outis-intro-en.mp4"><img src="docs/media/outis-intro-en.jpg" width="820" alt="Play the Outis intro video: five accounts running one workflow at the same time"></a><br>
  <sub>Watch the intro (2:16): separate browsers, five accounts at once, signing in from the vault, posting to five pages</sub>
</p>

**[Install](#install)** · **[First steps](#first-steps)** · **[What to ask the AI](#what-to-ask-the-ai)** ·
**[Common problems](#common-problems)** · **[For developers](#for-developers)**

## What you can do with it

- **Keep accounts apart.** Each *profile* is its own browser, with its own logins, history, language and time zone. Work
  and personal accounts, or several shops, never mix.
- **Give each profile its own internet address.** Add a proxy once and choose which profiles use it.
- **Let an AI do the clicking.** Connect Claude, Codex, Gemini, Cursor and others, then ask in plain words. The AI opens
  a profile, reads the page, clicks and types.
- **Teach a task once, repeat it any time.** Save what the AI just did as a *workflow* and run it again on any profile.
- **Sign in without sharing passwords.** Passwords and 2FA codes sit in an encrypted vault on your computer. The AI can
  sign in with them but never sees them.

Outis is free and open source. Your profiles and passwords stay on your computer.

## Install

Download the file for your computer from the **[Releases page](https://github.com/zack-the-worker/outis/releases)**:

| Your computer | File to download |
|---|---|
| Mac with an Apple chip (M1 or newer) | `.dmg` |
| Windows 10 or 11 | setup `.exe` |
| Linux | `.deb`, `.rpm` or `.AppImage` |

Macs with an Intel chip are not supported yet.

### On a Mac

1. Open the `.dmg` and drag **Outis** into **Applications**.
2. Open the **Terminal** app (press `⌘ Space`, type `Terminal`, press Return), paste this line and press Return:

   ```bash
   xattr -dr com.apple.quarantine /Applications/Outis.app
   ```

3. Open Outis from Applications.

**Why step 2?** Outis is not registered with Apple (that takes a paid developer account), so macOS blocks it or says it
"is damaged and can't be opened". The line tells macOS that you trust this one app. Use it only on a copy downloaded from
the Releases page above. If macOS only says Outis cannot be opened, you can instead go to **System Settings → Privacy &
Security** and click **Open Anyway**.

### On Windows

Run the setup file. If Windows shows "Windows protected your PC", click **More info**, then **Run anyway**. The
installer is not signed yet, which is why Windows asks.

## First steps

**1. Wait for the browser to download.** The first time it opens, Outis downloads the browser it uses (about 140 MB) by
itself. A bar at the top shows the progress. Profiles open once it is done.

**2. Connect your AI app. Do not skip this one.** Without it, the AI cannot see or use Outis.

1. Click **Install MCP & Skill** at the bottom left.
2. Click **Install** next to the app you use: Claude, Codex, Gemini, Cursor, VS Code and others.
3. Quit that AI app completely and open it again.

*MCP* is the connection that lets the AI control Outis; the *skill* is the manual that teaches it how. Outis reminds you
until an AI app has both. In **Claude Desktop** the skill is added by hand: click **Download skill (.zip)**, then upload
the file under **Skills** in Claude's Settings.

**3. Create a profile.** Click **New profile** and give it any name you like, such as `Shop US 01`. You can rename it later
from its menu; its logins stay. Click **Start** and sign in to your accounts as in any browser.

## What to ask the AI

Type these in your AI app, in your own words:

- "Use Outis to open the profile Shop US 01 and tell me if there are new messages."
- "With Outis, look up the price of this product on three websites and put them in a table."
- "Post this text with the profile Shop US 01, then save the steps as a workflow."
- "Run that workflow on Shop US 01, Shop US 02 and Shop US 03."

If you name no profile, the AI uses a temporary one that is deleted afterwards.

Web pages can contain text written to trick an AI. Watch what it does, and keep it away from profiles that hold your bank
or main email account.

## Common problems

| What you see | What to do |
|---|---|
| Mac: "Outis is damaged" or "cannot be opened" | Do step 2 of [On a Mac](#on-a-mac) |
| A profile does not open right after installing | The browser is still downloading: wait for the bar at the top to finish |
| The AI says it has no Outis tools | Click **Install MCP & Skill**, then quit the AI app completely and open it again |
| **Needs update** next to an AI app | Click **Update**, then restart that AI app. This is normal after updating Outis |
| A website still asks for a captcha or a code | Finish it yourself in the profile's window, then tell the AI to continue |
| Too many profiles open, or not enough memory | Stop the ones you are not using |

To update Outis, download the new version and install it over the old one; it does not update itself. Your profiles are
kept. Still stuck? [Open an issue](https://github.com/zack-the-worker/outis/issues), without passwords or private data.

## Responsible use

Outis is built for testing your own sites, automating your own accounts, research and privacy. Many platforms
forbid multiple accounts, automated access or evading their anti-fraud systems in their terms of service; you are
responsible for complying with them and with applicable law. Do not use Outis for fraud, spam, credential stuffing
or any unauthorised access.

No tool makes you invisible: websites can still link profiles or notice automation. See the measured
[limitations](docs/technical-guide.md#limitations).

## For developers

| | |
|---|---|
| [Technical guide](docs/technical-guide.md) | Running from source, building the app, settings, Local API, MCP tools, workflows, limitations |
| [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) | How to send a change or report a vulnerability |
| [Credentials design](docs/credentials.md) · [Engineering notes](docs/engineering-notes.md) | How the vault works; decisions and measurements |

## License

Outis is released under the [MIT License](LICENSE).
