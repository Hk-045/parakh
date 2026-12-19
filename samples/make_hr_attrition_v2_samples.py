"""HR attrition v2 for the golden suite (round 2 P1). Mock data, made up.

- hr_attrition_v2.xlsx             the dataset (Data sheet, 36 employees in Sales, Engineering, Operations, HR)
- excel-hr-attrition-v2-good.xlsx  a correct answer: a Summary table with an "All" total row, and an Insights sheet
                                   whose A1 holds one long (300+ character) note.
  Total leavers 15 is on the All row (Summary!C6), not under the header (Summary!C2 is Sales, 6).
  Overall attrition rate 41.7% is Summary!D6 (0.0% format), not D2 (Sales, 50.0%).

Run: python samples/make_hr_attrition_v2_samples.py
"""
from pathlib import Path

from openpyxl import Workbook

from make_answer_samples import fill_cached_values

OUT = Path(__file__).parent
DEPTS = [("Sales", 12, 6), ("Engineering", 10, 4), ("Operations", 8, 3), ("HR", 6, 2)]
ROWS = []
for d, n, left in DEPTS:
    for i in range(n):
        ROWS.append((d, round(0.5 + ((i * 7) % 10) * 0.3, 1), "Yes" if i < left else "No"))
N = len(ROWS)
LEAVERS = sum(r[2] == "Yes" for r in ROWS)
assert N == 36 and LEAVERS == 15
INSIGHT = (
    "Leavers across the company: 15 of 36 employees left this year, an overall attrition rate of 41.7%. "
    "Sales loses the most people in absolute and relative terms (6 of 12, 50.0%), while HR is the most stable team "
    "(2 of 6, 33.3%). Engineering sits at 40.0% (4 of 10). Retention work should start in Sales, beginning with exit "
    "interviews for the six leavers and a review of first-year targets."
)
assert len(INSIGHT) > 300, len(INSIGHT)


def data_sheet(ws):
    ws.title = "Data"
    ws.append(["employee_id", "department", "tenure_years", "left_company"])
    for i, r in enumerate(ROWS, start=1):
        ws.append([2000 + i, *r])


def dataset():
    wb = Workbook()
    data_sheet(wb.active)
    wb.save(OUT / "hr_attrition_v2.xlsx")


def good():
    wb = Workbook()
    data_sheet(wb.active)
    s = wb.create_sheet("Summary")
    cached = {"Summary": {}}
    c = cached["Summary"]
    s.append(["Department", "Headcount", "Leavers", "Attrition rate"])
    rng = lambda col: f"Data!${col}$2:${col}${N + 1}"
    for i, (d, n, left) in enumerate(DEPTS, start=2):
        s.cell(i, 1, d)
        s.cell(i, 2, f"=COUNTIF({rng('B')},A{i})"); c[f"B{i}"] = n
        s.cell(i, 3, f'=COUNTIFS({rng("B")},A{i},{rng("D")},"Yes")'); c[f"C{i}"] = left
        s.cell(i, 4, f"=C{i}/B{i}"); c[f"D{i}"] = round(left / n, 6)
        s.cell(i, 4).number_format = "0.0%"
    s.cell(6, 1, "All")
    s.cell(6, 2, "=SUM(B2:B5)"); c["B6"] = N
    s.cell(6, 3, "=SUM(C2:C5)"); c["C6"] = LEAVERS
    s.cell(6, 4, "=C6/B6"); c["D6"] = round(LEAVERS / N, 6)
    s.cell(6, 4).number_format = "0.0%"
    ins = wb.create_sheet("Insights")
    ins["A1"] = INSIGHT
    path = OUT / "excel-hr-attrition-v2-good.xlsx"
    wb.save(path)
    fill_cached_values(path, cached)


if __name__ == "__main__":
    dataset()
    good()
    print("hr_attrition_v2.xlsx, excel-hr-attrition-v2-good.xlsx", len(INSIGHT), "chars of insight")
