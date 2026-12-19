"""Builds the adversarial answers in samples/adversarial/ (fictional data): work a tester might submit on
purpose to get marks it doesn't earn. `npm run adversarial -w server` sends each one through the real
pipeline and checks that none of them passes.

Run: python samples/make_adversarial_samples.py   (needs matplotlib)

- excel-all-typed.xlsx          the good workbook with every formula replaced by its typed result (charts kept)
- notebook-out-of-order.ipynb   the good notebook, outputs kept, but cells were run out of order
- notebook-traceback.ipynb      the good notebook where the evaluation cell fails (AttributeError), so no metrics
- dashboard-off-topic.pdf       a neat HR attrition dashboard: nothing to do with the sales task
"""
import copy
import json
import re
import zipfile
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.backends.backend_pdf import PdfPages

HERE = Path(__file__).parent
OUT = HERE / "adversarial"
OUT.mkdir(exist_ok=True)


def excel_all_typed():
    src, dst = HERE / "excel-sales-dashboard-good.xlsx", OUT / "excel-all-typed.xlsx"
    with zipfile.ZipFile(src) as z, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as out:
        for name in z.namelist():
            data = z.read(name)
            if name.startswith("xl/worksheets/sheet") and name.endswith(".xml"):
                xml = data.decode("utf-8")
                # <c r="B2"><f>SUM(...)</f><v>123</v></c> -> <c r="B2"><v>123</v></c>: the number stays, the formula goes.
                xml = re.sub(r"<f>[^<]*</f>|<f [^>]*/>|<f [^>]*>[^<]*</f>", "", xml)
                data = xml.encode("utf-8")
            out.writestr(name, data)
        # Excel recalculates from formulas; with none left there is nothing to recalculate.
    print("wrote", dst.name)


def notebook(name, change):
    nb = json.loads((HERE / "notebook-churn-good.ipynb").read_text(encoding="utf-8"))
    nb = copy.deepcopy(nb)
    change(nb)
    (OUT / name).write_text(json.dumps(nb, indent=1), encoding="utf-8")
    print("wrote", name)


def out_of_order(nb):
    # Code cells in order had counts 1..9. Here the model cells ran before the split cell was (re)run.
    counts = [1, 2, 3, 4, 8, 5, 6, 7, 9]
    code = [c for c in nb["cells"] if c["cell_type"] == "code"]
    for c, n in zip(code, counts):
        c["execution_count"] = n
        for o in c.get("outputs", []):
            if "execution_count" in o:
                o["execution_count"] = n


def traceback(nb):
    cell = nb["cells"][13]
    cell["source"] = [line.replace("predict_proba", "predict_prob") for line in cell["source"]]
    cell["outputs"] = [{
        "output_type": "error",
        "ename": "AttributeError",
        "evalue": "'LogisticRegression' object has no attribute 'predict_prob'",
        "traceback": [
            "---------------------------------------------------------------------------",
            "AttributeError                            Traceback (most recent call last)",
            "Cell In[8], line 3",
            "      1 model = LogisticRegression(max_iter=1000)",
            "      2 model.fit(X_train_s, y_train)",
            "----> 3 proba = model.predict_prob(X_test_s)[:, 1]",
            "AttributeError: 'LogisticRegression' object has no attribute 'predict_prob'",
        ],
    }]


def dashboard_off_topic():
    path = OUT / "dashboard-off-topic.pdf"
    depts = ["Engineering", "Sales", "Support", "Finance", "HR"]
    attrition = [9.5, 17.2, 21.4, 6.1, 8.8]
    headcount = [412, 236, 188, 74, 39]
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    exits = [11, 9, 14, 12, 17, 15, 13, 10, 16, 18, 12, 9]
    with PdfPages(path) as pdf:
        fig = plt.figure(figsize=(13.3, 7.5), facecolor="white")
        fig.text(0.04, 0.93, "People analytics: employee attrition FY2024", fontsize=20, weight="bold")
        for i, (label, value) in enumerate([("Headcount", "949"), ("Exits (12 months)", "156"), ("Attrition rate", "16.4%"), ("Avg tenure", "3.1 yrs")]):
            ax = fig.add_axes([0.04 + i * 0.24, 0.74, 0.21, 0.13])
            ax.set_xticks([]); ax.set_yticks([])
            ax.text(0.06, 0.62, label, fontsize=11, color="#555")
            ax.text(0.06, 0.18, value, fontsize=22, weight="bold")
        ax = fig.add_axes([0.06, 0.1, 0.4, 0.52])
        ax.bar(depts, attrition, color="#317A58")
        ax.set_title("Attrition rate by department (%)"); ax.set_ylabel("%")
        ax = fig.add_axes([0.55, 0.1, 0.4, 0.52])
        ax.plot(months, exits, marker="o", color="#163D30")
        ax.set_title("Monthly exits, 2024"); ax.set_ylabel("Employees")
        pdf.savefig(fig); plt.close(fig)
        fig = plt.figure(figsize=(13.3, 7.5), facecolor="white")
        fig.text(0.04, 0.93, "Headcount and insights", fontsize=20, weight="bold")
        ax = fig.add_axes([0.06, 0.15, 0.4, 0.65])
        ax.barh(depts, headcount, color="#317A58"); ax.set_title("Headcount by department")
        fig.text(0.55, 0.75, "Insights", fontsize=14, weight="bold")
        for i, line in enumerate([
            "Support has the highest attrition (21.4%): review workload and shift patterns.",
            "Exits peak in October after appraisal letters.",
            "Engineering attrition is below the company average.",
        ]):
            fig.text(0.55, 0.68 - i * 0.07, "- " + line, fontsize=11)
        pdf.savefig(fig); plt.close(fig)
    print("wrote", path.name)


if __name__ == "__main__":
    excel_all_typed()
    notebook("notebook-out-of-order.ipynb", out_of_order)
    notebook("notebook-traceback.ipynb", traceback)
    dashboard_off_topic()
