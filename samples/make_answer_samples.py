"""Builds the sample student answers in samples/ (fictional data).
Run: python samples/make_answer_samples.py   (needs openpyxl for the .xlsx files)

- excel-sales-dashboard-good.xlsx         Data (cleaned sales_data.xlsx), Calc (formulas, cached results), Dashboard, 2 titled charts
- excel-sales-dashboard-mistakes.xlsx     same, but Calc!D12 is a typed number, total revenue leaves out West, the bar chart has no title
- excel-sales-dashboard-typed.xlsx        the good workbook with one slip: Calc!D12 is a typed number (demo seed variant)

The churn notebooks are built (and really executed) by make_notebook_samples.py.
"""
import json
import random
import re
import zipfile
from pathlib import Path

from openpyxl import Workbook
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.chart.series import SeriesLabel
from openpyxl.formatting.rule import ColorScaleRule

OUT = Path(__file__).parent
REGIONS = ["North", "South", "East", "West"]


DATA = json.loads((OUT / "sales_data.json").read_text(encoding="utf-8"))  # from server: npx tsx src/scripts/make-samples.ts
ORDERS = DATA["orders"]  # duplicates already removed
MONTHS_2024 = [f"2024-{m:02d}" for m in range(1, 13)]
PRODUCTS = ["Laptop", "Phone", "Tablet", "Monitor", "Headphones"]


def fill_cached_values(path: Path, values: dict):
    """openpyxl saves formulas without results (<v></v>). Write the results in, as Excel would after
    calculating, so a checker reading cached values sees real numbers. values: {sheet: {cell: value}}."""
    with zipfile.ZipFile(path) as z:
        files = {n: z.read(n) for n in z.namelist()}
        wb = files["xl/workbook.xml"].decode()
    names = re.findall(r'<sheet [^>]*name="([^"]+)"', wb)
    for i, name in enumerate(names, start=1):
        key = f"xl/worksheets/sheet{i}.xml"
        xml = files[key].decode()
        for ref, v in values.get(name, {}).items():
            pat = re.compile(rf'<c r="{ref}"([^>]*)><f>(.*?)</f><v></v></c>')
            if isinstance(v, str):
                rep = lambda m: f'<c r="{ref}"{m.group(1)} t="str"><f>{m.group(2)}</f><v>{v}</v></c>'
            else:
                rep = lambda m: f'<c r="{ref}"{m.group(1)}><f>{m.group(2)}</f><v>{v}</v></c>'
            xml, n = pat.subn(rep, xml)
            assert n == 1, (name, ref)
        files[key] = xml.encode()
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for n, b in files.items():
            z.writestr(n, b)


def excel(path: Path, mistakes: bool, typed: bool = False):
    """Good: every KPI a formula, 2 titled charts. Mistakes: Calc!D12 typed, total misses West, an untitled chart."""
    wb = Workbook()
    data = wb.active
    data.title = "Data"
    data.append(["order_id", "order_date", "region", "product", "quantity", "amount"])
    for o in ORDERS:
        data.append([o["order_id"], o["order_date"], o["region"], o["product"], o["quantity"], o["amount"]])
    last = data.max_row
    F = f"Data!$F$2:$F${last}"
    cached = {"Calc": {}, "Dashboard": {}}
    calc = wb.create_sheet("Calc")
    cv = cached["Calc"]

    # Revenue grid: month x region (SUMIFS), totals per month and per region.
    calc.append(["Month", "North", "South", "East", "West", "Total"])
    grid = {}
    for i, m in enumerate(MONTHS_2024, start=2):
        calc.cell(row=i, column=1, value=m)
        for j, reg in enumerate(REGIONS, start=2):
            col = calc.cell(row=1, column=j).column_letter
            ref = f"{col}{i}"
            val = sum(o["amount"] for o in ORDERS if o["region"] == reg and o["order_date"].startswith(m))
            grid[(m, reg)] = val
            if (mistakes or typed) and ref == "D12":
                calc[ref] = val  # pasted as a typed number instead of the SUMIFS formula
            else:
                calc[ref] = f'=SUMIFS({F},Data!$C$2:$C${last},{col}$1,Data!$B$2:$B${last},$A{i}&"*")'
                cv[ref] = val
        calc[f"F{i}"] = f"=SUM(B{i}:E{i})"
        cv[f"F{i}"] = sum(grid[(m, r)] for r in REGIONS)
    calc["A14"] = "Total"
    for j, reg in enumerate(REGIONS + ["Total"], start=2):
        col = calc.cell(row=1, column=j).column_letter
        calc[f"{col}14"] = f"=SUM({col}2:{col}13)"
        cv[f"{col}14"] = sum(o["amount"] for o in ORDERS if reg == "Total" or o["region"] == reg)

    # Revenue by product
    calc["K1"], calc["L1"] = "Product", "Revenue"
    by_product = {}
    for i, prod in enumerate(PRODUCTS, start=2):
        calc[f"K{i}"] = prod
        calc[f"L{i}"] = f"=SUMIFS({F},Data!$D$2:$D${last},K{i})"
        by_product[prod] = cv[f"L{i}"] = sum(o["amount"] for o in ORDERS if o["product"] == prod)

    # KPI block
    total = sum(o["amount"] for o in ORDERS)
    n = len(ORDERS)
    by_region = {r: cv[f"{calc.cell(row=1, column=j).column_letter}14"] for j, r in enumerate(REGIONS, start=2)}
    calc["H1"], calc["I1"] = "KPI", "Value"
    calc["H2"] = "Total revenue 2024"
    if mistakes:
        calc["I2"] = "=SUM(B14:D14)"  # West (E14) left out
        cv["I2"] = sum(by_region[r] for r in ["North", "South", "East"])
    else:
        calc["I2"] = "=SUM(B14:E14)"
        cv["I2"] = total
    calc["H3"], calc["I3"] = "Number of orders", f"=COUNTA(Data!A2:A{last})"
    cv["I3"] = n
    calc["H4"], calc["I4"] = "Average order value", f"=ROUND(SUM({F})/I3,2)"
    cv["I4"] = round(total / n, 2)
    calc["H5"], calc["I5"] = "Top product by revenue", "=INDEX(K2:K6,MATCH(MAX(L2:L6),L2:L6,0))"
    cv["I5"] = max(by_product, key=by_product.get)
    calc["H6"], calc["I6"] = "Top region by revenue", "=INDEX(B1:E1,MATCH(MAX(B14:E14),B14:E14,0))"
    cv["I6"] = max(by_region, key=by_region.get)
    if not mistakes:
        calc.conditional_formatting.add("F2:F13", ColorScaleRule(start_type="min", start_color="FFFFFF", end_type="max", end_color="63BE7B"))

    dash = wb.create_sheet("Dashboard")
    dv = cached["Dashboard"]
    dash["A1"] = "Sales dashboard 2024"
    for r, (label, src) in enumerate([("Total revenue", "I2"), ("Orders", "I3"), ("Average order value", "I4"), ("Top product", "I5")], start=3):
        dash[f"A{r}"], dash[f"B{r}"] = label, f"=Calc!{src}"
        dv[f"B{r}"] = cv[src]
    top_month = max(MONTHS_2024, key=lambda m: cv[f"F{MONTHS_2024.index(m) + 2}"])
    dash["A8"] = (
        f"Insights: {cv['I6']} brings the most revenue; {top_month} was the best month; "
        f"{cv['I5']}s make up {round(by_product[cv['I5']] / total * 100)}% of revenue."
    )

    line = LineChart()
    line.title = "Monthly revenue 2024"
    line.y_axis.title = "Revenue (Rs)"
    line.x_axis.title = "Month"
    line.add_data(Reference(calc, min_col=6, min_row=1, max_row=13), titles_from_data=True)
    line.set_categories(Reference(calc, min_col=1, min_row=2, max_row=13))
    dash.add_chart(line, "D3")
    bar = BarChart()
    if not mistakes:
        bar.title = "Revenue by region"
        bar.y_axis.title = "Revenue (Rs)"
        bar.x_axis.title = "Region"
    bar.add_data(Reference(calc, min_col=2, max_col=5, min_row=14, max_row=14), from_rows=True, titles_from_data=False)
    bar.set_categories(Reference(calc, min_col=2, max_col=5, min_row=1, max_row=1))
    bar.series[0].tx = SeriesLabel(v="Revenue 2024")
    dash.add_chart(bar, "D20")
    wb.save(path)
    fill_cached_values(path, cached)


if __name__ == "__main__":
    import sys
    only = sys.argv[1:]  # e.g. "typed" to write just that file
    if not only or "good" in only:
        excel(OUT / "excel-sales-dashboard-good.xlsx", mistakes=False)
    if not only or "mistakes" in only:
        excel(OUT / "excel-sales-dashboard-mistakes.xlsx", mistakes=True)
    if not only or "typed" in only:
        excel(OUT / "excel-sales-dashboard-typed.xlsx", mistakes=False, typed=True)
    print("written to", OUT)
