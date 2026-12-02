# Security Policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report privately via GitHub's **Security → Report a vulnerability** (private advisory) on this repository. Include the plugin version, OS, the Orca version, and steps to reproduce.

You should get an acknowledgement within 7 days.

## Scope

Auto Compact runs as an Orca `trusted-worker`. It reads local agent transcripts and types slash commands into agent terminals. Issues of particular interest:

- Any way to make the plugin type something other than a single-line slash command into a terminal
- Typing into a terminal that is not an idle, running agent session
- Reading files outside the transcript locations listed in the README
- Any network access
