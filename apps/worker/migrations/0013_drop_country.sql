-- Left over from the country rules, which were removed.
ALTER TABLE users DROP COLUMN country;
ALTER TABLE debts DROP COLUMN country;
ALTER TABLE debts DROP COLUMN limitation_warned;
