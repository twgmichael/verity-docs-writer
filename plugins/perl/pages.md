# Perl: page guidance

- Say on `Home.md` that the code was read, not run, so anything created while it
  runs may be missing. Say that frameworks are not covered. Give how many files
  were read and not read (counts only; the list is added separately).
- Where the project's layout kept something from being documented, say so.
- Describe only what the scan results show. Give no advice.
- `Components.md`: one `###` section per package or script, then a table of
  dependencies: Module | Used for | From.
- `Entry-Points.md`: a table: Kind | Name | File | Access. Add a Switches column
  only if some entry point has `switches`. Show access `none seen` as "none seen
  in this code", and never as "open".
- `Data.md`: one `###` section per item, with a table of its fields. For an item
  with no fields to list, leave out the table.
