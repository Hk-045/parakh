"""Builds the sample student answers in samples/ (fictional data).
Run: python samples/make_answer_samples.py   (needs openpyxl for the .xlsx files)

- excel-sales-dashboard-good.xlsx         Data (cleaned sales_data.xlsx), Calc (formulas, cached results), Dashboard, 2 titled charts
- excel-sales-dashboard-mistakes.xlsx     same, but Calc!D12 is a typed number, total revenue leaves out West, the bar chart has no title
- notebook-churn-good.ipynb               all cells run, outputs saved
- notebook-churn-with-error.ipynb         a KeyError traceback and two cells never run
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


def excel(path: Path, mistakes: bool):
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
            if mistakes and ref == "D12":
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


def cell(kind, src, outputs=None, n=None):
    c = {"cell_type": kind, "metadata": {}, "source": src}
    if kind == "code":
        c["execution_count"] = n
        c["outputs"] = outputs or []
    return c


def stream(text):
    return {"output_type": "stream", "name": "stdout", "text": text}


def notebook(path: Path, broken: bool):
    cells = [
        cell("markdown", "# Churn prediction\nPredict which telecom customers will leave."),
        cell("code", "import pandas as pd\nfrom sklearn.model_selection import train_test_split, cross_val_score\nfrom sklearn.linear_model import LogisticRegression", [], 1),
        cell("code", "df = pd.read_csv('churn.csv')\nprint(df.shape)", [stream("(7043, 21)\n")], 2),
        cell("markdown", "## EDA\nAbout 26% of customers churned; month-to-month contracts churn most."),
        cell("code", "print(df['Churn'].value_counts(normalize=True).round(3))", [stream("No     0.735\nYes    0.265\n")], 3),
    ]
    if broken:
        cells.append(cell("code", "X = df.drop(columns=['churn'])", [{
            "output_type": "error", "ename": "KeyError", "evalue": "\"['churn'] not found in axis\"",
            "traceback": ["KeyError: \"['churn'] not found in axis\""],
        }], 4))
        cells.append(cell("code", "X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42)", [], None))
        cells.append(cell("code", "model = LogisticRegression(max_iter=1000).fit(X_train, y_train)\nprint(model.score(X_test, y_test))", [], None))
    else:
        cells.append(cell("code", "X = pd.get_dummies(df.drop(columns=['customerID', 'Churn']), drop_first=True)\ny = (df['Churn'] == 'Yes').astype(int)", [], 4))
        cells.append(cell("code", "X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42, stratify=y)", [], 5))
        cells.append(cell("code", "model = LogisticRegression(max_iter=1000)\nscores = cross_val_score(model, X_train, y_train, cv=5, scoring='roc_auc')\nprint('CV ROC-AUC:', scores.mean().round(3))", [stream("CV ROC-AUC: 0.842\n")], 6))
        cells.append(cell("markdown", "## Result\nLogistic regression reaches 0.84 ROC-AUC in 5-fold CV. Contract type and tenure matter most."))
    nb = {"cells": cells, "metadata": {"kernelspec": {"name": "python3", "display_name": "Python 3", "language": "python"}}, "nbformat": 4, "nbformat_minor": 5}
    path.write_text(json.dumps(nb, indent=1), encoding="utf-8")


excel(OUT / "excel-sales-dashboard-good.xlsx", mistakes=False)
excel(OUT / "excel-sales-dashboard-mistakes.xlsx", mistakes=True)
notebook(OUT / "notebook-churn-good.ipynb", broken=False)
notebook(OUT / "notebook-churn-with-error.ipynb", broken=True)
print("written to", OUT)
