---
"@mark1russell7/scheduler": patch
---

`slope(series, window)` gives the change of a series for each step over a window. The velocity and the acceleration of a value curve are this one function. `planValue`, `dailyChange` and the simulator of `/simulate` read it, and they read one sum of the values by day. Their results do not change. PATCH, the bump of a new export before 1.0.0.
