---
"@mark1russell7/scheduler": minor
---

Three rules of a lease broker are data of the engine. The policy `lease-queue` has the param `openHold`: with `claim`, a hold with no start keeps the claim of the first job in place of its needs. A job has the field `reserve`: the room above the capacity that a forced start can use. A job has the field `loanMs`: with the room `lendable` of the state and the param `loanMaxMs` of the policy, it borrows room for a limited time. The tick takes each loan back and gives it in `loanEnds`. The entry `/load` runs jobs with a claim, a reserve and a loan. MINOR, the bump of a breaking change before 1.0.0: the types `WaitReason`, `PassReason` and `FactEvent` have one more member each, so a full `switch` over them needs one more case. The new fields and params are optional, and their defaults keep the earlier picks.
