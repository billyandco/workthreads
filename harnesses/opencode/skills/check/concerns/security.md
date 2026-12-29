# Security
Applies when: the diff touches auth, sessions, tokens, permissions, security rules (Firestore/Storage), payments, data deletion, migrations, network clients, logging, analytics, or user input handling.
Also read: the security and secrets sections of the `AGENTS.md` files on the path of each changed file.

- SEC-01 No secret, token, API key, or password as a literal in code, tests, fixtures, or config.
- SEC-02 No secret or personal data (email, phone, address, token, user id) written to logs, analytics, or error reports.
- SEC-03 Input from users or the network is validated at the boundary (type, length, range) before use.
- SEC-04 No authorisation check removed or bypassed. A new route, endpoint, or rule requires auth unless the brief says it is public.
- SEC-05 A security rules file change comes with rules tests.
- SEC-06 No `http://` URL, disabled TLS check, or rule like `allow read, write: if true`.
- SEC-07 A delete or destructive operation is scoped (no unbounded delete or query) and starts from an explicit user action.
- SEC-08 No dependency from a git URL or a path outside the repo.
