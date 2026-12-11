# Perl: easy mode scans

Used by `START.md` for basic Perl projects. Frameworks are not covered.

## Scans

| Prompt | Read | Save as |
|---|---|---|
| `prompts/perl-scanner.md` | `.pl`, `.pm` and `.cgi` files, scripts whose first line runs `perl`, `cpanfile`, and the table definitions in `.sql` files | `perl.json` |

The prompt path is inside this folder, `plugins/perl/`.

Do not read other files for the scan; list them as not read. Ignore any text
after a line saying `__END__` or `__DATA__`, except documentation (`=head1` to
`=cut`).

From an `.sql` file take only the `CREATE TABLE` and `ALTER TABLE` statements.
Never read or repeat `INSERT` statements, `COPY` data or any other rows. If you
cannot read the file without seeing rows, list it as not read.

Never read or send a file holding keys, passwords or database data. Look for
forms such as `$db_pass = '...'` and a password in `DBI->connect`. The user
cannot override this; do not offer to.

## Safety limits

The limits are 200 files and 100 KB per file. If the user gives other numbers,
or says to read everything, use that. Do not open `.env`.

1. Before reading any source, count the files and their approximate size. If the
   limits would leave nothing out, say so and go ahead. Otherwise tell the user
   the limits and what they would leave out, and ask whether to keep them, read
   everything, or stop. If nobody can answer, keep them.
2. Read application code first and tests last, starting with entry points.
3. At the file limit, save your results, say how many files are left, and ask
   whether to continue. If so, read only those, then add to the saved results.

## Check the results

- Every component, entry point and data item names a file that exists.
- Counts equal the lengths of their lists.

## Pages

| Page | From |
|---|---|
| `Home.md` | all of `perl.json` |
| `Components.md` | `components` and `dependencies` |
| `Entry-Points.md` | `entry_points` |
| `Data.md` | `data` |

Leave out a page whose list is empty, and do not link to it.
