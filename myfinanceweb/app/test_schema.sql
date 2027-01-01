-- Copied from mypersonalfinance/ddl. Both books define these tables the same way.
CREATE TABLE categories (
    id serial NOT NULL,
    name text NOT NULL,
    CONSTRAINT categories_pkey PRIMARY KEY (id)
);

CREATE TABLE expense_type (
    id serial NOT NULL,
    type character varying NOT NULL,
    CONSTRAINT expense_type_pkey PRIMARY KEY (id),
    CONSTRAINT expense_type_type_key UNIQUE (type)
);

CREATE TABLE subcategories (
    id serial NOT NULL,
    name text NOT NULL,
    category_id integer NOT NULL,
    expense_type_id integer NOT NULL DEFAULT 1,
    CONSTRAINT subcategories_pkey PRIMARY KEY (id),
    CONSTRAINT subcategories_category_id_fkey FOREIGN KEY (category_id) REFERENCES categories (id),
    CONSTRAINT subcategories_expense_type_id_fkey FOREIGN KEY (expense_type_id) REFERENCES expense_type (id)
);

CREATE TABLE expenses (
    id serial NOT NULL,
    date date NOT NULL,
    merchant text NOT NULL,
    category_id integer NOT NULL,
    subcategory_id integer NOT NULL,
    cost numeric(10,2) NOT NULL,
    comments text,
    adjusted_cost numeric(10,2),
    is_capital boolean NOT NULL DEFAULT false,
    source_account text,
    CONSTRAINT expenses_pkey PRIMARY KEY (id),
    CONSTRAINT expenses_source_account_nonblank CHECK (source_account IS NULL OR source_account ~ '[^[:space:]]'),
    CONSTRAINT expenses_category_id_fkey FOREIGN KEY (category_id) REFERENCES categories (id),
    CONSTRAINT expenses_subcategory_id_fkey FOREIGN KEY (subcategory_id) REFERENCES subcategories (id)
);

-- A purchase can repeat on another account; historical rows without a source keep their own uniqueness.
CREATE UNIQUE INDEX expenses_date_merchant_cost_source_account_key
    ON expenses (date, merchant, cost, source_account) WHERE source_account IS NOT NULL;
CREATE UNIQUE INDEX expenses_date_merchant_cost_null_source_key
    ON expenses (date, merchant, cost) WHERE source_account IS NULL;

CREATE TABLE expense_splits (
    expense_id integer NOT NULL,
    position smallint NOT NULL,
    subcategory_id integer NOT NULL,
    amount numeric(10,2) NOT NULL,
    CONSTRAINT expense_splits_pkey PRIMARY KEY (expense_id, position),
    CONSTRAINT expense_splits_amount_check CHECK (amount <> 0),
    CONSTRAINT expense_splits_expense_id_fkey FOREIGN KEY (expense_id) REFERENCES expenses (id) ON DELETE CASCADE,
    CONSTRAINT expense_splits_subcategory_id_fkey FOREIGN KEY (subcategory_id) REFERENCES subcategories (id)
);

-- finance_web must not be able to write here.
CREATE TABLE merchant_name_auto_match (
    id serial NOT NULL,
    merchant_name text NOT NULL,
    merchant_category text NOT NULL,
    merchant_subcategory text NOT NULL,
    CONSTRAINT merchant_name_auto_match_pkey PRIMARY KEY (id)
);
