**New in 2.15.4: safer updates**
- 🛠️ **Fixed:** after an update, Note Tiger could stop with "Note Tiger isn't responding" because Windows was still checking the new files when it started.
  - The installer now waits a few seconds before starting Note Tiger again.
  - If Note Tiger still can't start, it tries again every 45 seconds, a few times, instead of giving up.

Your settings, sessions and rulebooks are kept when you update.
