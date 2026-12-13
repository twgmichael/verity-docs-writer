# General: page guidance

Used for code no dedicated plugin covers.

- Say on `Home.md` that these pages came from general detection and may be less
  detailed or less accurate than a dedicated plugin would produce. Give the
  languages found, and how many files were read and skipped (counts only; the list
  is added separately).
- `Components.md`: one `###` section per component, then a table of dependencies.
- `Entry-Points.md`: a table: Kind | Name | File | Access. Show access `none seen`
  as "none seen in this code", and never as "open".
- `Data.md`: one `###` section per item, with a table of its fields. For an item
  with no fields to list, leave out the table.
