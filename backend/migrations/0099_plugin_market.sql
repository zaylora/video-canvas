CREATE TABLE plugin_market_identity (
    id integer PRIMARY KEY CHECK (id = 1),
    origin text NOT NULL,
    secret bytea NOT NULL,
    nonce bytea NOT NULL,
    account_mask text NOT NULL DEFAULT ''
);
CREATE TABLE plugin_market_prompts (
    actor_id bigint PRIMARY KEY,
    seen_at timestamptz NOT NULL DEFAULT now()
);
