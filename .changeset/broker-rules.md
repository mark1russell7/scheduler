---
"@mark1russell7/scheduler": minor
---

Three rules of a lease broker are data of the engine. The policy `lease-queue` has the param `openHold`: with `claim`, a hold with no start keeps the claim of the first job in place of its needs. A job has the field `reserve`: the room above the capacity that a forced start can use. A job has the field `loanMs`: with the room `lendable` of the state and the param `loanMaxMs` of the policy, it borrows room for a limited time. The tick takes each loan back and gives it in `loanEnds`. The entry `/load` runs jobs with a claim, a reserve and a loan. MINOR: new optional fields, params and exports with defaults that keep the earlier picks. The union types of the events and of the wait reasons have one more member each.
