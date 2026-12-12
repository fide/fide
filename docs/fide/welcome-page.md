# Welcome page

On a new installation, Welcome helps you set up an agent, bring in existing work and connect a phone. Reopen it from **Settings → About → Welcome page → Open**.

## Agents

Choose **Set up** beside an agent. Follow the prompts to install its CLI and sign in. When prompted for a code, paste it and select **Finish**. If the environment can’t run the installer for you, follow the instructions in the terminal.

**Set up all** installs missing agents together and walks through sign-in one at a time. Use **Add more agents** for other providers, including Pi. To change provider settings later, open **Settings → Providers**.

Once an agent is ready, you can import work or choose **Start**. Choose **Start without an agent** to finish setup later.

## Phone

Choose **Set up** under Phone to scan the QR code. If Fide Connect is unavailable, use a pairing code from **Settings → Sharing & access**.

## Projects and conversation import

Importing is optional. Under **Import existing work**, choose [a previous installation](./environments.md#import-projects-from-t3-code) to bring over organized threads and groups, or **Agent history** for sessions saved directly by Claude Code, Codex or Pi. Fide looks for T3 Code history in `~/.t3` on the selected environment; if your T3 Code history lives on another computer, connect Fide on that machine first, or choose a custom T3 Code folder under **Settings → Projects → Import…** ([Move from T3 Code](./environments.md#move-from-t3-code)). Review the folders and confirm each import separately. Anyone with project access can read the copies.

You can return to the same choices from **Add project** or **Settings → Projects → Import…**. If you used both sources, import organized threads first so Fide can exclude matching agent sessions.

### Agent history limits

- Fide imports conversations active in the last 30 days. Enable Pi to include its sessions.
- Each conversation keeps the first user prompt and recent visible messages, up to 200 messages total. Attachments and tool activity stay behind.
- Empty or malformed sessions, files over 4 GiB, sessions with over 32 MiB of retained text and metadata, and sessions with over 100,000 records are skipped.
- Each pass reads up to 100 conversations and 4 GiB per project. Select the same folder again to continue a larger import. Fide skips conversations it already imported.
