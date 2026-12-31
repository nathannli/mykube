-- Copied from mypersonalfinance/ddl/finance. Exists only in `finance` at present.
CREATE TABLE contribution_room (
    plan text NOT NULL CHECK (plan IN ('TFSA', 'RRSP')),
    tax_year smallint NOT NULL,
    room numeric(10,2) NOT NULL,
    PRIMARY KEY (plan, tax_year)
);

CREATE TABLE registered_contributions (
    id serial PRIMARY KEY,
    date date NOT NULL,
    plan text NOT NULL CHECK (plan IN ('TFSA', 'RRSP')),
    account text NOT NULL,
    account_name text,
    tax_year smallint NOT NULL,
    amount numeric(10,2) NOT NULL CHECK (amount > 0),
    seq smallint NOT NULL DEFAULT 1,
    UNIQUE (date, plan, account, amount, seq)
);
