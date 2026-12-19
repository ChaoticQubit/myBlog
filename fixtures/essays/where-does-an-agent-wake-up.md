---
title: "Where does an agent wake up?"
slug: "where-does-an-agent-wake-up"
summary: "What a second worker can recover after an interrupted run."
tags: [agents, rust, durability]
status: published
date: 2026-12-12
projects: [troupekit]
session:
  sources:
    - id: restart-worker
      primary: true
      repository: ChaoticQubit/troupekit
      commit: "530398b55ea0a82d34f536fed7d9ca768bbbf490"
      path: crates/troupekit/examples/kill_resume.rs
      lines: [180, 186]
      label: "Stop the first worker and start the second"
  book: "The Dispossessed"
  film: "After Yang"
---

Sample essay: illustrative text for development, not published writing.

Start a three-step job. Interrupt its second step. What can the next
worker safely repeat?[^restart]

[^restart]: Inspect the two worker processes in the pinned source.

## A question for the boundary

What evidence would a worker need before repeating an external action?

```rust
// Sample: pick up at the first step that is not done.
fn resume(job: &Job) -> Option<&Step> {
    job.steps().iter().find(|step| !step.done())
}
```
