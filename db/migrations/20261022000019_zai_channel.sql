-- migrate:up

-- The Zai channel (Australian bank deposits by webhook).
--
-- Decided 2026-10-22:
--  * One source, ZAI_WEBHOOK. Zai publishes no source IPs, so a push is identified by its
--    signature (checked in the API before anything is stored), not by an address.
--  * Rail FIAT only: Zai carries NPP, direct credit and BPAY deposits, all bank money.
--  * ACTIVE from the start. With no signing key configured the endpoint answers 503, so
--    nothing is accepted before the key is set.
INSERT INTO stp.channel (channel_code, channel_name, status) VALUES ('ZAI', 'Zai', 'ACTIVE');
INSERT INTO stp.channel_rail (channel_code, rail) VALUES ('ZAI', 'FIAT');
INSERT INTO stp.channel_source (channel_code, source_address, status, note)
VALUES ('ZAI', 'ZAI_WEBHOOK', 'ACTIVE',
        'Zai webhook, authenticated by the Webhooks-signature header');

-- migrate:down

DELETE FROM stp.channel_source WHERE channel_code = 'ZAI';
DELETE FROM stp.channel_rail WHERE channel_code = 'ZAI';
DELETE FROM stp.channel WHERE channel_code = 'ZAI';
