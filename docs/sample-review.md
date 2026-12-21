# Sample review comment

This is a **sample** of the markdown the bot posts as its one living
comment on a pull request (rendered by `src/lib/format.ts` from a
validated structured review). It is illustrative, not a real review of a
real PR. In the posted comment, a hidden HTML marker
(`<!-- pr-review-bot:owner/repo#12@<head-sha> -->`) sits above this text
so the bot can find and update its own comment on the next push.

---

## 🤖 PR Review Bot

🛑 **Verdict: Request changes**

Adds JWT login with role-based access. The route structure and password
hashing look solid, but the token is returned in a way that exposes it to
XSS, and the new auth middleware has no tests.

### Findings

#### 🟠 Major

- **JWT stored in localStorage** (`frontend/src/auth/login.ts:42`)
  Tokens in `localStorage` are readable by any injected script, so one XSS
  bug becomes full account takeover.
  _Suggestion:_ Set the token as an `httpOnly`, `SameSite=Lax` cookie from
  the server and keep only non-sensitive user info in client state.
- **Role check trusts a client-supplied header** (`backend/middleware/auth.js:18`)
  `req.headers["x-user-role"]` is set by the caller, so any user can claim
  the admin role. Roles must come from the verified token payload or the
  database, never from request headers.
  _Suggestion:_ Read the role from `req.user` after JWT verification and
  delete the header fallback.

#### 🟡 Minor

- **Login error leaks which field was wrong** (`backend/routes/auth.js:57`)
  "No account with that email" vs "Wrong password" lets attackers
  enumerate registered emails.
  _Suggestion:_ Return one generic "Invalid email or password" message.

#### ⚪ Nits

- **Leftover debug log** (`backend/routes/auth.js:63`)
  `console.log(req.body)` also logs plaintext passwords in production.
  _Suggestion:_ Remove it, or log only the email with a real logger.

### 🧪 Missing tests

- No test that a non-admin token is rejected from admin routes.
- No test for expired or tampered JWTs in the auth middleware.

### 👍 Positives

- Passwords are hashed with bcrypt before storage, never compared in
  plaintext.
- Login input is validated before it reaches the database query.

---
_AI-generated review (gemini-2.5-flash) by pr-review-bot. Verify before acting on it._
