-- migrate:up

-- "Reset login" is a password reset (a new one-time password, and the user is signed out
-- everywhere), so the Approval Setting page calls it that. Only the display name changes; the code
-- CREDENTIAL_RESET is what the rest of the system uses.
UPDATE iam.dict_request_type SET name = 'Password Reset' WHERE code = 'CREDENTIAL_RESET';

-- migrate:down

UPDATE iam.dict_request_type SET name = 'Reset login' WHERE code = 'CREDENTIAL_RESET';
