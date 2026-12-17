"""Builds the sample student answers in samples/ (fictional data).
Run: python samples/make_answer_samples.py   (needs openpyxl for the .xlsx files)

- excel-sales-dashboard-good.xlsx         Data, Calc (formulas) and Dashboard sheets, 2 charts
- excel-sales-dashboard-typed-number.xlsx same, but Calc!D12 is a typed number and only 1 chart
- notebook-churn-good.ipynb               all cells run, outputs saved
- notebook-churn-with-error.ipynb         a KeyError traceback and two cells never run
"""
import json
import random
from pathlib import Path

from openpyxl import Workbook
from openpyxl.chart import BarChart, LineChart, Reference

OUT = Path(__file__).parent
REGIONS = ["North", "South", "East", "West"]
MONTHS = ["2025-01", "2025-02", "2025-03", "2025-04", "2025-05", "2025-06"]


def orders():
    rnd = random.Random(7)
    rows = []
    for i in range(1, 121):
        month = MONTHS[(i - 1) % 6]
        rows.append([1000 + i, f"{month}-{rnd.randint(1, 28):02d}", REGIONS[rnd.randint(0, 3)], rnd.randint(2, 40) * 50])
    return rows


def excel(path: Path, typed_number: bool):
    wb = Workbook()
    data = wb.active
    data.title = "Data"
    data.append(["order_id", "order_date", "region", "amount"])
    for r in orders():
        data.append(r)
    last = data.max_row

    calc = wb.create_sheet("Calc")
    calc.append(["Month", "North", "South", "East", "West", "Total"])
    for i, m in enumerate(MONTHS, start=2):
        calc.cell(row=i, column=1, value=m)
        for j, reg in enumerate(REGIONS, start=2):
            col = calc.cell(row=1, column=j).column_letter
            calc.cell(row=i, column=j, value=f'=SUMIFS(Data!$D$2:$D${last},Data!$C$2:$C${last},{col}$1,Data!$B$2:$B${last},$A{i}&"*")')
        calc.cell(row=i, column=6, value=f"=SUM(B{i}:E{i})")
    # KPI block: rows 10-13, values in column D.
    calc["C10"], calc["D10"] = "KPI", "Value"
    calc["C11"], calc["D11"] = "Total revenue", f"=SUM(Data!D2:D{last})"
    calc["C12"], calc["D12"] = "Orders", f"=COUNTA(Data!A2:A{last})"
    calc["C13"], calc["D13"] = "Average order value", "=ROUND(D11/D12,2)"
    if typed_number:
        calc["D12"] = 120  # typed in instead of =COUNTA(...)

    dash = wb.create_sheet("Dashboard")
    dash["A1"] = "Sales dashboard, Jan-Jun 2025"
    dash["A3"], dash["B3"] = "Total revenue", "=Calc!D11"
    dash["A4"], dash["B4"] = "Orders", "=Calc!D12"
    dash["A5"], dash["B5"] = "Average order value", "=Calc!D13"
    dash["A7"] = "Insights: West grows fastest from March; East is flat; average order value is steady."

    line = LineChart()
    line.title = "Monthly revenue"
    line.add_data(Reference(calc, min_col=6, min_row=1, max_row=7), titles_from_data=True)
    line.set_categories(Reference(calc, min_col=1, min_row=2, max_row=7))
    dash.add_chart(line, "D3")
    if not typed_number:
        bar = BarChart()
        bar.title = "Revenue by region"
        bar.add_data(Reference(calc, min_col=2, max_col=5, min_row=1, max_row=7), titles_from_data=True)
        bar.set_categories(Reference(calc, min_col=1, min_row=2, max_row=7))
        dash.add_chart(bar, "D20")
    wb.save(path)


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


excel(OUT / "excel-sales-dashboard-good.xlsx", typed_number=False)
excel(OUT / "excel-sales-dashboard-typed-number.xlsx", typed_number=True)
notebook(OUT / "notebook-churn-good.ipynb", broken=False)
notebook(OUT / "notebook-churn-with-error.ipynb", broken=True)
print("written to", OUT)
