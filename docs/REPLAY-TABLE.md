# The replay table of the policies

This file comes from `packages/scheduler/src/table.test.ts`. Do not edit it. After a change that is correct, write it again with `vitest run src/table.test.ts -u`.

Each row is one policy with its default params on the same jobs. `policyTable` gives the rows. The wait of a job that can start but gets no pick goes to the end of the horizon. The use of a resource is a mean over the span of the run.

## A recorded hour of memory leases

63 leases come at their recorded times, and 4 leases run at the start. The capacity is 5563 MB, and the horizon is 56 minutes. No lease has a deadline, so `earliest-deadline` gives the picks of `fifo`.

| Policy | Started | Not started | Mean wait (min) | p50 (min) | p95 (min) | Longest (min) | Span (min) | Use of `memory` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `multiqueue` | 60 | 3 | 8.5 | 0.0 | 35.9 | 56.0 | 56.0 | 80.8% |
| `fifo` | 61 | 2 | 8.5 | 0.0 | 34.8 | 41.9 | 56.0 | 80.8% |
| `strict-priority` | 61 | 2 | 8.2 | 0.0 | 34.0 | 41.9 | 56.0 | 80.8% |
| `shortest-job` | 63 | 0 | 7.3 | 0.0 | 31.8 | 39.5 | 56.0 | 80.9% |
| `shortest-remaining` | 63 | 0 | 7.3 | 0.0 | 31.8 | 39.5 | 56.0 | 80.9% |
| `earliest-deadline` | 61 | 2 | 8.5 | 0.0 | 34.8 | 41.9 | 56.0 | 80.8% |
| `fair-share` | 62 | 1 | 7.9 | 0.0 | 34.0 | 56.0 | 56.0 | 80.9% |
| `stride` | 60 | 3 | 8.5 | 0.0 | 35.9 | 56.0 | 56.0 | 80.8% |
| `lottery` | 62 | 1 | 8.0 | 0.0 | 33.9 | 38.9 | 56.0 | 80.8% |
| `drf` | 60 | 3 | 8.8 | 0.0 | 36.4 | 56.0 | 56.0 | 80.8% |
| `backfill` | 61 | 2 | 8.5 | 0.0 | 34.8 | 41.9 | 56.0 | 80.8% |
| `conservative-backfill` | 61 | 2 | 8.5 | 0.0 | 34.8 | 41.9 | 56.0 | 80.8% |
| `priority-order` | 60 | 3 | 8.4 | 0.0 | 34.0 | 56.0 | 56.0 | 80.8% |
| `score-order` | 60 | 3 | 8.7 | 0.0 | 34.8 | 56.0 | 56.0 | 80.8% |
| `due-order` | 60 | 3 | 8.4 | 0.0 | 34.0 | 56.0 | 56.0 | 80.8% |
| `lease-queue` | 61 | 2 | 8.3 | 0.0 | 34.0 | 41.9 | 56.0 | 80.8% |
| `multiqueue, then shortest-job` | 60 | 3 | 8.3 | 0.0 | 36.5 | 56.0 | 56.0 | 80.8% |
| `multiqueue, then earliest-deadline` | 60 | 3 | 8.6 | 0.0 | 35.9 | 56.0 | 56.0 | 80.8% |
| `vote of fifo, shortest-job and drf` | 60 | 3 | 8.8 | 0.0 | 36.4 | 56.0 | 56.0 | 80.8% |

## A recorded plan of a queue of work

314 jobs wait, and 16 jobs run at the start. There are 3 worker lanes, and the horizon is 720 hours. The jobs that do not start have a dependency that does not end in the plan. Each job needs one lane, so the backfill policies give the picks of `fifo`.

| Policy | Started | Not started | Mean wait (h) | p50 (h) | p95 (h) | Longest (h) | Span (h) | Use of `lanes` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `multiqueue` | 232 | 82 | 183.4 | 169.0 | 458.5 | 499.8 | 114.2 | 99.0% |
| `fifo` | 232 | 82 | 173.8 | 182.8 | 395.9 | 417.2 | 114.0 | 99.2% |
| `strict-priority` | 232 | 82 | 177.1 | 189.8 | 395.9 | 417.2 | 113.3 | 99.8% |
| `shortest-job` | 232 | 82 | 164.1 | 167.1 | 392.3 | 454.1 | 117.6 | 96.1% |
| `shortest-remaining` | 232 | 82 | 164.1 | 167.1 | 392.3 | 454.1 | 117.6 | 96.1% |
| `earliest-deadline` | 232 | 82 | 173.8 | 182.8 | 395.9 | 417.2 | 114.0 | 99.2% |
| `fair-share` | 232 | 82 | 185.0 | 184.7 | 448.4 | 494.5 | 113.1 | 100.0% |
| `stride` | 232 | 82 | 186.3 | 186.1 | 451.2 | 498.1 | 113.8 | 99.4% |
| `lottery` | 232 | 82 | 186.9 | 192.6 | 454.4 | 498.4 | 114.0 | 99.2% |
| `drf` | 232 | 82 | 179.4 | 185.1 | 434.2 | 476.9 | 113.3 | 99.8% |
| `backfill` | 232 | 82 | 173.8 | 182.8 | 395.9 | 417.2 | 114.0 | 99.2% |
| `conservative-backfill` | 232 | 82 | 173.8 | 182.8 | 395.9 | 417.2 | 114.0 | 99.2% |
| `priority-order` | 232 | 82 | 185.8 | 188.7 | 485.7 | 497.7 | 113.5 | 99.6% |
| `score-order` | 232 | 82 | 181.5 | 178.2 | 469.6 | 478.7 | 114.0 | 99.2% |
| `due-order` | 232 | 82 | 185.8 | 188.7 | 485.7 | 497.7 | 113.5 | 99.6% |
| `lease-queue` | 232 | 82 | 176.4 | 190.6 | 395.9 | 417.2 | 114.2 | 99.0% |
| `multiqueue, then shortest-job` | 232 | 82 | 169.7 | 170.5 | 409.3 | 508.6 | 115.5 | 97.9% |
| `multiqueue, then earliest-deadline` | 232 | 82 | 177.2 | 170.6 | 421.9 | 435.0 | 113.5 | 99.6% |
| `vote of fifo, shortest-job and drf` | 232 | 82 | 178.5 | 187.8 | 415.9 | 471.1 | 113.5 | 99.6% |
