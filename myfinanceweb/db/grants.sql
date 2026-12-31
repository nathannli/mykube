GRANT SELECT ON expenses, categories, subcategories, expense_type TO finance_web;
GRANT UPDATE (category_id, subcategory_id, adjusted_cost, comments, is_capital) ON expenses TO finance_web;
GRANT SELECT, INSERT, DELETE ON expense_splits TO finance_web;

DO $$
BEGIN
    IF to_regclass('public.contribution_room') IS NOT NULL THEN
        GRANT SELECT ON contribution_room TO finance_web;
    END IF;
    IF to_regclass('public.registered_contributions') IS NOT NULL THEN
        GRANT SELECT ON registered_contributions TO finance_web;
    END IF;
END $$;
