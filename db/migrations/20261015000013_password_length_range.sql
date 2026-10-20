-- The minimum password length may be set between 10 and 20 (was 12 to 128).
--
-- Decided 2026-10-15: a chosen password is 10 to 20 characters and must contain an upper-case
-- letter, a lower-case letter and a special character. The upper bound of 20 and the character
-- classes are fixed in the application; this column is the part an administrator can change, the
-- lowest length a password may have, and it can no longer go below 10 or above 20. The stored
-- value (14) is inside the new range.

-- migrate:up

ALTER TABLE iam.security_policy DROP CONSTRAINT security_policy_password_min_length_check;
ALTER TABLE iam.security_policy
  ADD CONSTRAINT security_policy_password_min_length_check
  CHECK (password_min_length >= 10 AND password_min_length <= 20);

-- migrate:down

UPDATE iam.security_policy SET password_min_length = 12 WHERE password_min_length < 12;
ALTER TABLE iam.security_policy DROP CONSTRAINT security_policy_password_min_length_check;
ALTER TABLE iam.security_policy
  ADD CONSTRAINT security_policy_password_min_length_check
  CHECK (password_min_length >= 12 AND password_min_length <= 128);
