---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

The replay of a real pick history with the multiqueue. This is a PATCH change because the packages are before 1.0.0 and each export is new.

- `multiqueueReplay` of the entry `/multiqueue` gives one pick of the policy for each start of a history. The input has the jobs with their open windows and run lengths, the starts and the runs that go on.
- Each pick has its wait, the rule that gave it and the mark of a switch to another repository. The starts with no open job are in `idle`.
- `@procedures/scheduler` adds `scheduler.multiqueueReplay`. Its span and its log record have the counts of the jobs, the starts, the picks of each rule, the switches and the idle starts.
