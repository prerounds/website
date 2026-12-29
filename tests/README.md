# Tests for the member area

These run on a developer machine only. They are not part of the website (see `.vercelignore`).

- `db.test.mjs`: loads `db/001_member_area.sql` into a local Postgres (PGlite) and checks seating, table size,
  same-gender tables, blocking, bookings and matching, room codes, reliability, reports and pauses, host tools, and permissions.
- `ui.test.mjs`: opens the real pages in Chrome against a local server (`devserver.mjs`) with a pretend video service,
  with several members at once.

To run: copy this folder somewhere outside the site, `npm i @electric-sql/pglite playwright-core`, fix the two paths at the
top of `harness.mjs` and `devserver.mjs` if the site is not at `/home/claude/website`, then `node db.test.mjs` and `node ui.test.mjs`.
