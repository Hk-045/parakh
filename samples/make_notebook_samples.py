"""Builds the churn notebook samples (MOCK data, made for the Parakh demo).

- telco_churn.csv: 7,043 synthetic telecom customers (about 26% churn), generated with a fixed seed.
- notebook-churn-good.ipynb: EDA, split before any fitting, 5-fold cross-validation of two models,
  test metrics, and a written conclusion.
- notebook-churn-mistakes.ipynb: scaler.fit_transform(X) before the split (data leakage), a KeyError
  traceback cell, cells run out of order, and metrics printed with no interpretation.
- notebook-churn-mid.ipynb: a sound but thin notebook: split before scaling (no leakage), one model, no
  cross-validation, little EDA, and one line of interpretation.
- notebook-churn-solid.ipynb: right pipeline (split first, two models with 5-fold CV), but the one chart has no
  title or axis labels and the results are read thinly (accuracy praised, recall ignored).
- notebook-churn-not-run.ipynb: the good notebook saved without running it (no outputs), for the demo seed.

Both notebooks are really executed with `jupyter nbconvert --execute`, so every output is genuine.
Only the mistakes notebook's execution counts are edited afterwards, to show cells that were run out of
order (what happens when a student re-runs one cell by hand).

Run from the repo root:  python samples/make_notebook_samples.py
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent


def make_dataset() -> None:
    rng = np.random.default_rng(7)
    n = 7043
    contract = rng.choice(["Month-to-month", "One year", "Two year"], size=n, p=[0.55, 0.21, 0.24])
    payment = rng.choice(["Electronic check", "Mailed check", "Bank transfer", "Credit card"], size=n, p=[0.34, 0.23, 0.22, 0.21])
    tenure = np.clip(rng.gamma(1.6, 18, size=n).round(), 0, 72).astype(int)
    internet = rng.choice(["Fiber optic", "DSL", "No"], size=n, p=[0.44, 0.34, 0.22])
    base = np.where(internet == "Fiber optic", 85, np.where(internet == "DSL", 58, 22))
    monthly = np.round(base + rng.normal(0, 9, size=n), 2).clip(18, 120)
    support_calls = rng.poisson(1.3, size=n)
    total = np.round(monthly * np.maximum(tenure, 0) + rng.normal(0, 30, size=n), 2).clip(0)
    total = total.astype(object)
    total[rng.choice(n, size=11, replace=False)] = None  # a few blanks, like the real telco data
    logit = (
        -1.2
        + np.where(contract == "Month-to-month", 1.35, np.where(contract == "One year", -0.25, -1.4))
        - 0.035 * tenure
        + 0.018 * (monthly - 65)
        + np.where(payment == "Electronic check", 0.45, 0)
        + 0.22 * support_calls
    )
    churn = rng.random(n) < 1 / (1 + np.exp(-logit))
    df = pd.DataFrame(
        {
            "customer_id": [f"C{100000 + i}" for i in range(n)],
            "tenure": tenure,
            "contract": contract,
            "payment_method": payment,
            "internet_service": internet,
            "monthly_charges": monthly,
            "total_charges": total,
            "support_calls": support_calls,
            "churn": np.where(churn, "Yes", "No"),
        }
    )
    df.to_csv(HERE / "telco_churn.csv", index=False)
    print(f"telco_churn.csv: {n} rows, churn rate {churn.mean():.3f}")


def md(text: str) -> dict:
    return {"cell_type": "markdown", "metadata": {}, "source": text.strip("\n")}


def code(text: str) -> dict:
    return {"cell_type": "code", "metadata": {}, "execution_count": None, "outputs": [], "source": text.strip("\n")}


def notebook(cells: list) -> dict:
    return {
        "cells": cells,
        "metadata": {
            "kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
            "language_info": {"name": "python"},
        },
        "nbformat": 4,
        "nbformat_minor": 5,
    }


GOOD = [
    md("""
# Customer churn prediction

Goal: predict which telecom customers will leave, and find what drives churn.
Data: `telco_churn.csv` (one row per customer).
"""),
    code("""
import numpy as np
import pandas as pd
import matplotlib.pyplot as plt
from sklearn.model_selection import train_test_split, StratifiedKFold, cross_val_score
from sklearn.pipeline import make_pipeline
from sklearn.impute import SimpleImputer
from sklearn.preprocessing import StandardScaler
from sklearn.linear_model import LogisticRegression
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import roc_auc_score, precision_score, recall_score, f1_score, confusion_matrix

RANDOM_STATE = 42
df = pd.read_csv('telco_churn.csv')
print(df.shape)
"""),
    md("## 1. Exploratory analysis"),
    code("""
df.info()
print(df.describe().round(1))
"""),
    code("""
print('Churn rate:')
print(df['churn'].value_counts(normalize=True).round(3))
print()
print('Churn rate by contract:')
print(df.groupby('contract')['churn'].apply(lambda s: (s == 'Yes').mean()).round(3))
print()
print('Median tenure (months) by churn:')
print(df.groupby('churn')['tenure'].median())
"""),
    code("""
fig, axes = plt.subplots(1, 2, figsize=(10, 3.5))
for label, part in df.groupby('churn'):
    axes[0].hist(part['tenure'], bins=24, alpha=0.6, label=f'churn = {label}')
    axes[1].hist(part['monthly_charges'], bins=24, alpha=0.6, label=f'churn = {label}')
axes[0].set_title('Tenure by churn'); axes[0].set_xlabel('Tenure (months)'); axes[0].set_ylabel('Customers')
axes[1].set_title('Monthly charges by churn'); axes[1].set_xlabel('Monthly charges'); axes[1].legend()
plt.tight_layout(); plt.show()
"""),
    md("@@EDA@@"),
    md("## 2. Features and split\nThe split comes first. Imputing and scaling are fitted on the training rows only."),
    code("""
y = (df['churn'] == 'Yes').astype(int)
X = pd.get_dummies(df.drop(columns=['customer_id', 'churn']), drop_first=True, dtype=float)
print('Missing values per column:', X.isna().sum()[X.isna().sum() > 0].to_dict())

X_train, X_test, y_train, y_test = train_test_split(
    X, y, test_size=0.2, stratify=y, random_state=RANDOM_STATE
)
print(X_train.shape, X_test.shape)
"""),
    code("""
imputer = SimpleImputer(strategy='median')
scaler = StandardScaler()
X_train_s = scaler.fit_transform(imputer.fit_transform(X_train))
X_test_s = scaler.transform(imputer.transform(X_test))
"""),
    md("## 3. Two models, 5-fold cross-validation on the training set"),
    code("""
cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=RANDOM_STATE)
models = {
    'Logistic regression': make_pipeline(SimpleImputer(strategy='median'), StandardScaler(), LogisticRegression(max_iter=1000)),
    'Random forest': make_pipeline(SimpleImputer(strategy='median'), RandomForestClassifier(n_estimators=300, min_samples_leaf=20, random_state=RANDOM_STATE)),
}
for name, pipe in models.items():
    scores = cross_val_score(pipe, X_train, y_train, cv=cv, scoring='roc_auc')
    print(f'{name}: CV roc_auc = {scores.mean():.3f} (+/- {scores.std():.3f})')
"""),
    md("## 4. Test-set evaluation (logistic regression)"),
    code("""
model = LogisticRegression(max_iter=1000)
model.fit(X_train_s, y_train)
proba = model.predict_proba(X_test_s)[:, 1]
pred = (proba >= 0.5).astype(int)
print(f'roc_auc = {roc_auc_score(y_test, proba):.3f}')
print(f'precision = {precision_score(y_test, pred):.3f}')
print(f'recall = {recall_score(y_test, pred):.3f}')
print(f'f1 = {f1_score(y_test, pred):.3f}')
print('Confusion matrix [[TN FP] [FN TP]]:')
print(confusion_matrix(y_test, pred))
"""),
    code("""
coef = pd.Series(model.coef_[0], index=X.columns).sort_values()
print('Strongest drivers (standardised coefficients):')
print(pd.concat([coef.head(3), coef.tail(3)]).round(2))
"""),
    md("@@CONCLUSION@@"),
]

MISTAKES = [
    md("# Churn model"),
    code("""
import pandas as pd
from sklearn.model_selection import train_test_split
from sklearn.preprocessing import StandardScaler
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, precision_score, recall_score, roc_auc_score

df = pd.read_csv('telco_churn.csv')
df.head()
"""),
    code("""
print(df['MonthlyCharges'].mean())
"""),
    code("""
print(df['churn'].value_counts())
"""),
    code("""
y = (df['churn'] == 'Yes').astype(int)
X = pd.get_dummies(df.drop(columns=['customer_id', 'churn']), drop_first=True, dtype=float).fillna(0)
"""),
    code("""
scaler = StandardScaler()
X_scaled = scaler.fit_transform(X)
"""),
    code("""
X_train, X_test, y_train, y_test = train_test_split(X_scaled, y, test_size=0.2)
"""),
    code("""
model = LogisticRegression(max_iter=1000)
model.fit(X_train, y_train)
pred = model.predict(X_test)
print('accuracy', accuracy_score(y_test, pred))
print('precision', precision_score(y_test, pred))
print('recall', recall_score(y_test, pred))
print('roc_auc', roc_auc_score(y_test, model.predict_proba(X_test)[:, 1]))
"""),
    md("## Results"),
]

MID = [
    md("# Churn prediction"),
    code("""
import pandas as pd
from sklearn.model_selection import train_test_split
from sklearn.impute import SimpleImputer
from sklearn.preprocessing import StandardScaler
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, roc_auc_score, recall_score

df = pd.read_csv('telco_churn.csv')
print(df.shape)
print(df['churn'].value_counts(normalize=True).round(3))
"""),
    code("""
y = (df['churn'] == 'Yes').astype(int)
X = pd.get_dummies(df.drop(columns=['customer_id', 'churn']), drop_first=True, dtype=float)
X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, stratify=y, random_state=1)
imputer = SimpleImputer(strategy='median')
scaler = StandardScaler()
X_train_s = scaler.fit_transform(imputer.fit_transform(X_train))
X_test_s = scaler.transform(imputer.transform(X_test))
"""),
    code("""
model = LogisticRegression(max_iter=1000)
model.fit(X_train_s, y_train)
proba = model.predict_proba(X_test_s)[:, 1]
print('accuracy', round(accuracy_score(y_test, proba >= 0.5), 3))
print('roc_auc', round(roc_auc_score(y_test, proba), 3))
print('recall', round(recall_score(y_test, proba >= 0.5), 3))
"""),
    md("The model is decent (ROC-AUC above 0.8), so it can be used to find customers who may churn."),
]
SOLID = [
    md("# Churn prediction\nPredict which customers leave, from `telco_churn.csv`."),
    code("""
import pandas as pd
import matplotlib.pyplot as plt
from sklearn.model_selection import train_test_split, StratifiedKFold, cross_val_score
from sklearn.pipeline import make_pipeline
from sklearn.impute import SimpleImputer
from sklearn.preprocessing import StandardScaler
from sklearn.linear_model import LogisticRegression
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import accuracy_score, roc_auc_score, precision_score, recall_score

df = pd.read_csv('telco_churn.csv')
print(df.shape)
print(df['churn'].value_counts(normalize=True).round(3))
print(df.groupby('contract')['churn'].apply(lambda s: (s == 'Yes').mean()).round(3))
"""),
    code("""
df.groupby('contract')['churn'].apply(lambda s: (s == 'Yes').mean()).plot(kind='bar')
plt.show()
"""),
    code("""
y = (df['churn'] == 'Yes').astype(int)
X = pd.get_dummies(df.drop(columns=['customer_id', 'churn']), drop_first=True, dtype=float)
X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, stratify=y, random_state=42)
"""),
    code("""
cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
models = {
    'logreg': make_pipeline(SimpleImputer(strategy='median'), StandardScaler(), LogisticRegression(max_iter=1000)),
    'forest': make_pipeline(SimpleImputer(strategy='median'), RandomForestClassifier(n_estimators=200, min_samples_leaf=20, random_state=42)),
}
for name, pipe in models.items():
    print(name, round(cross_val_score(pipe, X_train, y_train, cv=cv, scoring='roc_auc').mean(), 3))
"""),
    code("""
best = models['logreg'].fit(X_train, y_train)
proba = best.predict_proba(X_test)[:, 1]
pred = (proba >= 0.5).astype(int)
print('accuracy', round(accuracy_score(y_test, pred), 3))
print('roc_auc', round(roc_auc_score(y_test, proba), 3))
print('precision', round(precision_score(y_test, pred), 3))
print('recall', round(recall_score(y_test, pred), 3))
"""),
    md("## Results\nAccuracy is high, so the model predicts churn well. Logistic regression is used because it scored a bit higher. Contract type matters for churn."),
]


def execute(path: Path) -> None:
    subprocess.run(
        ["jupyter", "nbconvert", "--to", "notebook", "--execute", "--inplace", "--ExecutePreprocessor.allow_errors=True", "--ExecutePreprocessor.timeout=180", str(path.name)],
        cwd=HERE,
        check=True,
        shell=sys.platform == "win32",
    )


def text_of(nb: dict, needle: str) -> str:
    for c in nb["cells"]:
        if c["cell_type"] == "code" and needle in "".join(c["source"]):
            return "".join("".join(o.get("text", "")) for o in c.get("outputs", []) if o.get("output_type") == "stream")
    raise KeyError(needle)


def fill_good(path: Path) -> None:
    nb = json.loads(path.read_text(encoding="utf-8"))
    df = pd.read_csv(HERE / "telco_churn.csv")
    rate = (df["churn"] == "Yes").mean()
    by_contract = df.groupby("contract")["churn"].apply(lambda s: (s == "Yes").mean())
    med = df.groupby("churn")["tenure"].median()
    eda = (
        "**What the data shows**\n\n"
        f"- {rate:.1%} of customers churned, so the classes are imbalanced: accuracy alone would mislead, and I report ROC-AUC, precision and recall.\n"
        f"- Month-to-month customers churn at {by_contract['Month-to-month']:.1%}, against {by_contract['One year']:.1%} on one-year and {by_contract['Two year']:.1%} on two-year contracts.\n"
        f"- Churners are newer: median tenure {med['Yes']:.0f} months against {med['No']:.0f} for customers who stayed.\n"
        "- `total_charges` has a few blank values; they are imputed with the training median after the split."
    )
    metrics = dict(line.split(" = ") for line in text_of(nb, "roc_auc_score(y_test").splitlines() if " = " in line)
    import re
    cv = [re.search(r"= ([\d.]+) \(\+/- ([\d.]+)\)", l).groups() for l in text_of(nb, "cross_val_score(").strip().splitlines()]
    drivers = text_of(nb, "Strongest drivers").strip().splitlines()[1:]
    conclusion = (
        "## 5. Conclusion\n\n"
        f"- 5-fold cross-validated ROC-AUC: {cv[0][0]} (± {cv[0][1]}) for logistic regression and {cv[1][0]} (± {cv[1][1]}) for the random forest. "
        "They are close, so I keep logistic regression: it is as good and much easier to explain to the retention team.\n"
        f"- On the held-out test set it reaches ROC-AUC {metrics['roc_auc']}, precision {metrics['precision']} and recall {metrics['recall']}. "
        "Recall is the weak point: at the 0.5 threshold we miss many churners, so for a retention campaign I would lower the threshold and accept more false alarms.\n"
        "- Top 3 churn drivers (largest coefficients): (1) contract type: two-year and one-year contracts churn far less than month-to-month; "
        "(2) tenure: longer-standing customers stay; (3) monthly charges: higher bills raise churn. Support calls and electronic-check payment add a little.\n\n"
        "Coefficients behind this:\n```\n" + "\n".join(drivers) + "\n```"
    )
    for c in nb["cells"]:
        if c["cell_type"] == "markdown" and "".join(c["source"]) == "@@EDA@@":
            c["source"] = eda
        if c["cell_type"] == "markdown" and "".join(c["source"]) == "@@CONCLUSION@@":
            c["source"] = conclusion
    path.write_text(json.dumps(nb, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")


def strip_env_noise(path: Path) -> None:
    """Drop stderr warnings and NumPy 1.x/2.x import noise from this machine's Python setup (not the student's work)."""
    nb = json.loads(path.read_text(encoding="utf-8"))
    for c in nb["cells"]:
        if c["cell_type"] == "code":
            c["outputs"] = [
                o
                for o in c["outputs"]
                if not (o.get("output_type") == "stream" and o.get("name") == "stderr")
                and not (o.get("output_type") == "error" and ("_ARRAY_API" in o.get("evalue", "") or "compiled using NumPy 1.x" in o.get("evalue", "")))
            ]
    path.write_text(json.dumps(nb, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")


def reorder_mistakes(path: Path) -> None:
    """Cells run out of order: the student re-ran the KeyError cell at the very end."""
    nb = json.loads(path.read_text(encoding="utf-8"))
    code_cells = [c for c in nb["cells"] if c["cell_type"] == "code"]
    # Run order: imports [1], value_counts [2], features [3], scaling [4], split [5], model [6], and the
    # KeyError cell last [7]. In the file the KeyError cell sits above value_counts, so the counts go 7 then 2.
    counts = [1, 7, 2, 3, 4, 5, 6]
    for c, n in zip(code_cells, counts):
        c["execution_count"] = n
        for o in c.get("outputs", []):
            if "execution_count" in o:
                o["execution_count"] = n
    path.write_text(json.dumps(nb, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")


def write_not_run(src: Path, dst: Path):
    """The good notebook as a student would upload it without running it: no outputs, no counts."""
    nb = json.loads(src.read_text(encoding="utf-8"))
    for c in nb["cells"]:
        if c["cell_type"] == "code":
            c["outputs"], c["execution_count"] = [], None
    dst.write_text(json.dumps(nb, indent=1, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    if sys.argv[1:] == ["solid"]:
        # Only the solid notebook: right pipeline and CV, but an unlabelled chart and a thin reading of the metrics.
        path = HERE / "notebook-churn-solid.ipynb"
        path.write_text(json.dumps(notebook(SOLID), indent=1) + "\n", encoding="utf-8")
        execute(path)
        strip_env_noise(path)
        print("executed", path.name)
        sys.exit(0)
    if sys.argv[1:] == ["mid"]:
        # Only the mid notebook (the others and the dataset stay exactly as they are).
        path = HERE / "notebook-churn-mid.ipynb"
        path.write_text(json.dumps(notebook(MID), indent=1) + "\n", encoding="utf-8")
        execute(path)
        strip_env_noise(path)
        print("executed", path.name)
        sys.exit(0)
    make_dataset()
    for name, cells in [("notebook-churn-good.ipynb", GOOD), ("notebook-churn-mistakes.ipynb", MISTAKES)]:
        path = HERE / name
        path.write_text(json.dumps(notebook(cells), indent=1) + "\n", encoding="utf-8")
        execute(path)
        strip_env_noise(path)
        print("executed", name)
    fill_good(HERE / "notebook-churn-good.ipynb")
    reorder_mistakes(HERE / "notebook-churn-mistakes.ipynb")
    write_not_run(HERE / "notebook-churn-good.ipynb", HERE / "notebook-churn-not-run.ipynb")
    print("done")
