"""HR attrition samples for the golden suite (final audit P1). Mock data, made up.

- hr_attrition.xlsx                      the dataset students download (Data sheet, 30 employees)
- excel-hr-attrition-mistakes.xlsx       a student's answer with three known mistakes:
    * Summary!C6 (total leavers) is a typed number, not a formula
    * the per-department AVERAGEIFS has no department criterion, so every department shows 1.4
    * the insight says IT attrition is 54.5%; the data says 60% (6 of 10)
  Right: IT headcount 10 (Summary!B3, =COUNTIF), average tenure of all employees 1.4 (Summary!B8).

Run: python samples/make_hr_attrition_samples.py
"""
from pathlib import Path

from openpyxl import Workbook

from make_answer_samples import fill_cached_values

OUT = Path(__file__).parent
DEPTS = ["Sales", "IT", "HR", "Ops"]
# (department, tenure_years, left_company, monthly_salary)
ROWS = [
    ("Sales", 2.4, "No", 52000), ("Sales", 1.1, "Yes", 48000), ("Sales", 3.0, "No", 61000), ("Sales", 0.8, "Yes", 45000),
    ("Sales", 1.9, "No", 55000), ("Sales", 2.2, "No", 58000), ("Sales", 0.6, "Yes", 43000), ("Sales", 1.5, "No", 50000),
    ("IT", 0.7, "Yes", 72000), ("IT", 1.2, "Yes", 81000), ("IT", 0.5, "Yes", 69000), ("IT", 2.6, "No", 95000),
    ("IT", 0.9, "Yes", 74000), ("IT", 1.8, "No", 88000), ("IT", 0.4, "Yes", 66000), ("IT", 1.3, "No", 79000),
    ("IT", 0.6, "Yes", 70000), ("IT", 2.1, "No", 91000),
    ("HR", 2.8, "No", 47000), ("HR", 1.6, "No", 44000), ("HR", 0.9, "Yes", 41000), ("HR", 2.0, "No", 46000), ("HR", 1.4, "No", 43000),
    ("Ops", 1.0, "Yes", 39000), ("Ops", 1.7, "No", 42000), ("Ops", 0.8, "No", 38000), ("Ops", 2.3, "No", 45000),
    ("Ops", 0.5, "Yes", 37000), ("Ops", 1.2, "No", 40000), ("Ops", 1.1, "No", 41000),
]
N = len(ROWS)
assert N == 30
avg = sum(r[1] for r in ROWS) / N
assert round(avg, 1) == 1.4, avg
it = [r for r in ROWS if r[0] == "IT"]
assert len(it) == 10 and sum(r[2] == "Yes" for r in it) == 6


def data_sheet(ws):
    ws.title = "Data"
    ws.append(["employee_id", "department", "tenure_years", "left_company", "monthly_salary"])
    for i, r in enumerate(ROWS, start=1):
        ws.append([1000 + i, *r])


def dataset():
    wb = Workbook()
    data_sheet(wb.active)
    wb.save(OUT / "hr_attrition.xlsx")


def mistakes():
    wb = Workbook()
    data_sheet(wb.active)
    s = wb.create_sheet("Summary")
    cached = {"Summary": {}}
    c = cached["Summary"]
    s.append(["Department", "Headcount", "Leavers", "Avg tenure (years)", "Attrition %"])
    rng = lambda col: f"Data!${col}$2:${col}${N + 1}"
    overall = round(avg, 1)
    for i, d in enumerate(DEPTS, start=2):
        rows = [r for r in ROWS if r[0] == d]
        s.cell(i, 1, d)
        s.cell(i, 2, f"=COUNTIF({rng('B')},A{i})"); c[f"B{i}"] = len(rows)
        s.cell(i, 3, f'=COUNTIFS({rng("B")},A{i},{rng("D")},"Yes")'); c[f"C{i}"] = sum(r[2] == "Yes" for r in rows)
        # Mistake: no department criterion, so every row shows the overall average.
        s.cell(i, 4, f'=ROUND(AVERAGEIFS({rng("C")},{rng("C")},">0"),1)'); c[f"D{i}"] = overall
        s.cell(i, 5, f"=C{i}/B{i}"); c[f"E{i}"] = round(sum(r[2] == "Yes" for r in rows) / len(rows), 6)
        s.cell(i, 5).number_format = "0.0%"
    s.cell(6, 1, "Total")
    s.cell(6, 2, "=SUM(B2:B5)"); c["B6"] = N
    s.cell(6, 3, 12)  # Mistake: typed, not =SUM(C2:C5)
    s.cell(8, 1, "Average tenure (all employees)")
    s.cell(8, 2, f"=ROUND(AVERAGE({rng('C')}),1)"); c["B8"] = overall
    s.cell(10, 1, "Insight")
    # Mistake: IT attrition is 60.0% (6 of 10), not 54.5%.
    s.cell(11, 1, "IT has the highest attrition: 54.5% of IT staff left, so retention work should start there.")
    path = OUT / "excel-hr-attrition-mistakes.xlsx"
    wb.save(path)
    fill_cached_values(path, cached)


if __name__ == "__main__":
    dataset()
    mistakes()
    print("hr_attrition.xlsx, excel-hr-attrition-mistakes.xlsx")
