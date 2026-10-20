-- A user's username may be their email address.
--
-- Decided 2026-10-15: new users sign in with their email address as the username, and it is not
-- case sensitive. The username is stored in lower case (the sign-in lower-cases what is typed and
-- compares it with the column as it is, so the unique index `uq_user_username` is also what makes
-- "Bob@x.com" and "bob@x.com" one account).
--
-- The old pattern (3 to 64 of a-z 0-9 . _ -) stays valid for the accounts that exist and for the
-- admin command; an email address is the other accepted shape. Email addresses are up to 254
-- characters; the pattern is the loose "something@something.something" the `email` column already
-- uses, because the application's own validation is the strict one and this must never be stricter
-- than it.

-- migrate:up

ALTER TABLE iam.user_account DROP CONSTRAINT user_account_username_check;
ALTER TABLE iam.user_account
  ADD CONSTRAINT user_account_username_check
  CHECK (
    username = lower(username)
    AND char_length(username) <= 254
    AND (username ~ '^[a-z0-9._-]{3,64}$' OR username ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')
  );

-- migrate:down

ALTER TABLE iam.user_account DROP CONSTRAINT user_account_username_check;
ALTER TABLE iam.user_account
  ADD CONSTRAINT user_account_username_check CHECK (username ~ '^[a-z0-9._-]{3,64}$');
