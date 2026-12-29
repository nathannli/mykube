GRANT SELECT ON expenses, categories, subcategories, expense_type TO finance_web;
GRANT UPDATE (category_id, subcategory_id, adjusted_cost, comments, is_capital) ON expenses TO finance_web;
GRANT SELECT, INSERT, DELETE ON expense_splits TO finance_web;
