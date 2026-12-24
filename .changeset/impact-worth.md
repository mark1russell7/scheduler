---
"@mark1russell7/scheduler": patch
---

The worth of an item over a graph of impacts. This is a PATCH change because the package is before 1.0.0 and each export is new.

- `worthOf` of the new entry `/worth` gives the worth of each item: its own value over a horizon, and the value that it brings forward in the items that it makes faster. An edge names an item or a group, and a graph can have cycles.
- `worthPaths` gives the paths of one item with the most value. `worthEdgesIn` gives the edges that make one item faster. `worthProblems` gives the problems of a graph.
