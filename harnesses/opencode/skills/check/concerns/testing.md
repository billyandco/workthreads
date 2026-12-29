# Testing
Applies when: any source or test file changed.
Also read: the task card criteria, the test plan (`## Test plan` in the plan file), the project test profile `.opencode/testing.md`, and the test sections of the `AGENTS.md` files on the path of each changed file.

- TST-01 Every criterion has a test, and that test asserts the result part of the criterion (after "When ..., ").
- TST-02 No test is skipped, deleted, or weakened in this diff (`skip:`, `.skip`, `xit`, a removed or loosened assertion).
- TST-03 No test mocks the unit under test. Fakes only at the edges: network, storage, device, clock.
- TST-04 No test waits with real sleeps or timers. It uses a fake clock or a bounded pump.
- TST-05 No test depends on another test's order or shared mutable state.
- TST-06 A bug fix comes with a regression test that reproduces the bug.
- TST-07 A test asserts behaviour, not only that code ran without error or that a value it set itself is still set.
- TST-08 Every row of the test plan has a test at its level. A missing level appears in the report as `Not verified: <level> (<reason>)`.
- TST-09 An integration test talks to the local env from the profile. It does not mock the boundary it is meant to test (the API client, database, rules, or storage).
- TST-10 An integration test seeds its own fixture with fixed ids and a fixed clock, and resets state before it runs. No production data, no shared remote env.
- TST-11 A golden test renders every size × theme × locale × text scale its plan row lists.
- TST-12 Golden images were produced by the profile's golden update command, not edited or copied by hand.
