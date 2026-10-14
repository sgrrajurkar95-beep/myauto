"""Parsing customer email addresses from CSV, Excel, or pasted text."""
import csv
import io
import re

EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$")
# "Jane Doe <jane@example.com>"
ANGLE_RE = re.compile(r"^\s*\"?([^\"<]*?)\"?\s*<([^>]+)>\s*$")

NAME_HEADERS = ("name", "full name", "fullname", "first name", "firstname", "customer", "customer name")


def is_valid_email(email):
    return bool(EMAIL_RE.match(email or "")) and ".." not in email


def _clean(value):
    return "" if value is None else str(value).strip()


def parse_text(text):
    """Parse pasted text. Accepts one entry per line (or comma/semicolon separated):
    - jane@example.com
    - jane@example.com, Jane Doe   (or Jane Doe, jane@example.com)
    - Jane Doe <jane@example.com>
    Returns (contacts, invalid) where contacts is a list of (email, name).
    """
    contacts, invalid = [], []
    for line in (text or "").splitlines():
        line = line.strip()
        if not line:
            continue
        m = ANGLE_RE.match(line)
        if m:
            _add(contacts, invalid, m.group(2), m.group(1))
            continue
        parts = [p.strip() for p in re.split(r"[,;\t]", line) if p.strip()]
        emails = [p for p in parts if "@" in p]
        others = [p for p in parts if "@" not in p]
        if len(emails) == 1 and len(others) <= 1:
            _add(contacts, invalid, emails[0], others[0] if others else "")
        elif emails and not others:
            for e in emails:  # several addresses on one line
                _add(contacts, invalid, e, "")
        else:
            invalid.append(line)
    return _dedupe(contacts), invalid


def parse_rows(rows):
    """Parse tabular rows (first row may be a header). Finds the email column by
    header name, falling back to the first column containing an address."""
    rows = [[_clean(c) for c in row] for row in rows if any(_clean(c) for c in row)]
    if not rows:
        return [], []

    header = [h.lower() for h in rows[0]]
    email_col = next((i for i, h in enumerate(header) if "mail" in h), None)
    name_col = next((i for i, h in enumerate(header) if h in NAME_HEADERS), None)
    has_header = email_col is not None or name_col is not None
    body = rows[1:] if has_header else rows

    if email_col is None:
        for row in body:
            email_col = next((i for i, c in enumerate(row) if is_valid_email(c)), None)
            if email_col is not None:
                break
    if email_col is None:
        return [], [" ".join(r) for r in body]

    # Combine "first name" + "last name" when there is no single name column.
    last_col = next((i for i, h in enumerate(header) if h in ("last name", "lastname", "surname")), None) if has_header else None

    contacts, invalid = [], []
    for row in body:
        email = row[email_col] if email_col < len(row) else ""
        name = row[name_col] if name_col is not None and name_col < len(row) else ""
        if last_col is not None and last_col < len(row) and row[last_col]:
            name = f"{name} {row[last_col]}".strip()
        if not email:
            continue
        _add(contacts, invalid, email, name)
    return _dedupe(contacts), invalid


def parse_file(filename, data):
    name = (filename or "").lower()
    if name.endswith((".xlsx", ".xlsm")):
        from openpyxl import load_workbook

        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        rows = []
        for ws in wb.worksheets:
            rows.extend(ws.iter_rows(values_only=True))
            break  # first sheet only
        wb.close()
        return parse_rows(rows)
    if name.endswith((".csv", ".txt")):
        text = data.decode("utf-8-sig", errors="replace")
        try:
            dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t")
        except csv.Error:
            dialect = csv.excel
        return parse_rows(csv.reader(io.StringIO(text), dialect))
    raise ValueError("Unsupported file type. Please upload a .csv or .xlsx file.")


def _add(contacts, invalid, email, name):
    email = _clean(email).strip("<>").lower()
    if email.startswith("mailto:"):
        email = email[7:]
    if is_valid_email(email):
        contacts.append((email, _clean(name)[:200]))
    else:
        invalid.append(email)


def _dedupe(contacts):
    seen, out = set(), []
    for email, name in contacts:
        if email not in seen:
            seen.add(email)
            out.append((email, name))
    return out
