# Release gate: employer pilot and clean installation

1. On Ubuntu 24.04 x86-64, build the Compose image and also run the native installer from a fresh checkout. Confirm that neither installation sends Telegram messages before pairing. Use a dedicated new bot, never an existing bot’s token.
2. Take a backup of the separate state/key locations. Configure credentials locally, pair a private test chat, and run doctor on a known workday. Verify that the selected date and account are correct and that background review remains off.
3. For an authorized account, test one real permitted append, one timed correction, one type-only correction and eligible whole-day leave. Start with synthetic/sandbox records if available. Capture before/after exact-day readback without publishing employee details. Check that other intervals and other controls are unchanged. Verify that repeated, stale and wrong-chat approvals cause no save.
4. Test a single opt-in scheduled reminder, actual-hours entry and skip. Restart during the synthetic/controlled workflow; verify the same proposal and no duplicate. For an uncertain save, use readback under the original key; never resend.
5. Exercise reports, balances and a selected PDF without exposing it. Keep PDF sharing off unless deliberately testing an authorized private chat. Record unsupported employer capabilities in the compatibility table.
6. Publish only after the owner signs off and redistribution rights, private-data scans and clean-install checks have all passed. Leave writes disabled by default.

The public repository is a development preview, not a tagged release or evidence of a live employer pilot.
