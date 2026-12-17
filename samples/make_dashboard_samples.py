"""Mock Power BI / Tableau dashboard exports for the "Power BI / Tableau: Sales dashboard" template.

Run: python samples/make_dashboard_samples.py   (needs matplotlib; reads sales_data.json from make-samples.ts)

These are MOCK dashboards drawn with matplotlib to look like a Power BI export. They are not real Power BI files.
- dashboard-sales-good.pdf        2 pages: 5 KPI cards that match the dataset, 4 titled visuals, insights
- dashboard-sales-mistakes.pdf    same layout, but the Total revenue card leaves out West, the region chart has
                                  no title or axis labels, and a pie chart has 12 slices (one per month)
- dashboard-sales-screenshot.png  the good dashboard on one screen (KPIs + 4 visuals), 1600 px wide

The pages carry no "mock" label (an evaluator would rightly flag one); the README says they are mock.
"""
import json
from collections import defaultdict
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
matplotlib.rcParams["pdf.fonttype"] = 42
matplotlib.rcParams["font.family"] = "DejaVu Sans"
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.backends.backend_pdf import PdfPages  # noqa: E402

HERE = Path(__file__).parent
BG = "#F3F2F1"
CARD = "#FFFFFF"
INK = "#252423"
MUTED = "#605E5C"
COLORS = ["#118DFF", "#12239E", "#E66C37", "#6B007B", "#E044A7", "#744EC2", "#D9B300", "#D64550", "#197278", "#1AAB40", "#15C6F4", "#4092FF"]
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def indian(n: float) -> str:
    """1,15,85,000 style grouping."""
    whole, _, frac = f"{n:.2f}".partition(".")
    neg = whole.startswith("-")
    whole = whole.lstrip("-")
    if len(whole) > 3:
        head, tail = whole[:-3], whole[-3:]
        groups = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        whole = ",".join(groups + [tail])
    out = ("-" if neg else "") + whole
    return out if frac == "00" else f"{out}.{frac}"


def load():
    orders = json.loads((HERE / "sales_data.json").read_text(encoding="utf-8"))["orders"]
    month = defaultdict(float)
    region = defaultdict(float)
    product = defaultdict(float)
    for o in orders:
        month[int(o["order_date"][5:7])] += o["amount"]
        region[o["region"]] += o["amount"]
        product[o["product"]] += o["amount"]
    total = sum(o["amount"] for o in orders)
    return {
        "orders": orders,
        "total": total,
        "count": len(orders),
        "aov": round(total / len(orders), 2),
        "month": [month[m] for m in range(1, 13)],
        "region": dict(sorted(region.items(), key=lambda kv: -kv[1])),
        "product": dict(sorted(product.items(), key=lambda kv: -kv[1])),
    }


def card(fig, x, y, w, h, label, value):
    ax = fig.add_axes([x, y, w, h])
    ax.set_facecolor(CARD)
    ax.set_xticks([])
    ax.set_yticks([])
    for s in ax.spines.values():
        s.set_color("#E1DFDD")
    ax.text(0.06, 0.62, value, fontsize=17, fontweight="bold", color=INK, transform=ax.transAxes)
    ax.text(0.06, 0.22, label, fontsize=9, color=MUTED, transform=ax.transAxes)


def panel(fig, rect):
    ax = fig.add_axes(rect)
    ax.set_facecolor(CARD)
    for s in ["top", "right"]:
        ax.spines[s].set_visible(False)
    ax.tick_params(labelsize=8, colors=MUTED)
    ax.set_axisbelow(True)
    return ax


def header(fig, title, page=None):
    fig.patch.set_facecolor(BG)
    fig.text(0.03, 0.95, "Sales dashboard 2024", fontsize=18, fontweight="bold", color=INK)
    fig.text(0.03, 0.915, f"{title}   ·   Filters: Year = 2024, Region = All, Product = All", fontsize=9, color=MUTED)
    if page:
        fig.text(0.97, 0.95, f"Page {page} of 2", fontsize=9, color=MUTED, ha="right")


def kpi_row(fig, d, mistakes, y=0.74, h=0.13):
    total = d["total"] - (d["region"]["West"] if mistakes else 0)
    kpis = [
        ("Total revenue 2024", f"₹{indian(total)}"),
        ("Number of orders", f"{d['count']}"),
        ("Average order value", f"₹{indian(d['aov'])}"),
        ("Top product by revenue", next(iter(d["product"]))),
        ("Top region by revenue", next(iter(d["region"]))),
    ]
    for i, (label, value) in enumerate(kpis):
        card(fig, 0.03 + i * 0.19, y, 0.175, h, label, value)


def line_chart(fig, rect, d):
    ax = panel(fig, rect)
    ax.plot(MONTHS, [v / 1e5 for v in d["month"]], color=COLORS[0], marker="o", linewidth=2)
    ax.set_ylim(0, max(d["month"]) / 1e5 * 1.15)
    ax.set_title("Monthly revenue 2024 (₹ lakh)", fontsize=11, loc="left", color=INK)
    ax.set_xlabel("Month", fontsize=8, color=MUTED)
    ax.set_ylabel("Revenue (₹ lakh)", fontsize=8, color=MUTED)
    ax.grid(axis="y", color="#EDEBE9")


def region_chart(fig, rect, d, mistakes):
    ax = panel(fig, rect)
    regions = list(d["region"].keys())
    ax.bar(regions, [d["region"][r] / 1e5 for r in regions], color=COLORS[1])
    if not mistakes:
        ax.set_title("Revenue by region (₹ lakh)", fontsize=11, loc="left", color=INK)
        ax.set_xlabel("Region", fontsize=8, color=MUTED)
        ax.set_ylabel("Revenue (₹ lakh)", fontsize=8, color=MUTED)
        for i, r in enumerate(regions):
            ax.text(i, d["region"][r] / 1e5, f"{d['region'][r] / 1e5:.1f}", ha="center", va="bottom", fontsize=8, color=INK)
    ax.grid(axis="y", color="#EDEBE9")


def product_chart(fig, rect, d):
    ax = panel(fig, rect)
    products = list(d["product"].keys())[::-1]
    values = [d["product"][p] / 1e5 for p in products]
    ax.barh(products, values, color=COLORS[2])
    for i, v in enumerate(values):
        ax.text(v, i, f" {v:.1f}", va="center", fontsize=8, color=INK)
    ax.set_xlim(0, max(values) * 1.15)
    ax.set_title("Revenue by product (₹ lakh)", fontsize=11, loc="left", color=INK)
    ax.set_xlabel("Revenue (₹ lakh)", fontsize=8, color=MUTED)
    ax.set_ylabel("Product", fontsize=8, color=MUTED)
    ax.grid(axis="x", color="#EDEBE9")


def share_chart(fig, rect, d, mistakes):
    ax = fig.add_axes(rect)
    if mistakes:
        ax.pie(d["month"], labels=MONTHS, colors=COLORS, textprops={"fontsize": 6}, startangle=90)
        ax.set_title("Revenue share by month", fontsize=11, color=INK)
    else:
        share = [d["product"][p] for p in d["product"]]
        ax.pie(share, labels=list(d["product"].keys()), colors=COLORS[:5], autopct="%1.0f%%", pctdistance=0.78,
               wedgeprops={"width": 0.42}, textprops={"fontsize": 8}, startangle=90)
        ax.set_title("Revenue share by product", fontsize=11, color=INK)


def insights(d):
    top = max(range(12), key=lambda i: d["month"][i])
    low = min(range(12), key=lambda i: d["month"][i])
    laptop = d["product"]["Laptop"] / d["total"] * 100
    east = d["region"]["East"]
    return [
        f"1. East is the strongest region with ₹{indian(east)}, about {east / d['total'] * 100:.0f}% of revenue.",
        f"2. {MONTHS[top]} is the best month at ₹{d['month'][top] / 1e5:.1f} lakh, more than double {MONTHS[low]} (₹{d['month'][low] / 1e5:.1f} lakh): plan stock for the peaks.",
        f"3. Laptops bring about {laptop:.0f}% of revenue from {sum(1 for o in d['orders'] if o['product'] == 'Laptop')} orders: the business depends on one product.",
    ]


def page1(fig, d, mistakes):
    header(fig, "Overview", page=1)
    kpi_row(fig, d, mistakes)
    line_chart(fig, [0.06, 0.1, 0.5, 0.52], d)
    region_chart(fig, [0.63, 0.1, 0.34, 0.52], d, mistakes)


def page2(fig, d, mistakes):
    header(fig, "Products and insights", page=2)
    product_chart(fig, [0.12, 0.42, 0.36, 0.44], d)
    share_chart(fig, [0.56, 0.4, 0.4, 0.48], d, mistakes)
    fig.text(0.06, 0.3, "Key insights", fontsize=12, fontweight="bold", color=INK)
    for i, t in enumerate(insights(d)):
        fig.text(0.06, 0.24 - i * 0.055, t, fontsize=9.5, color=INK)


def one_page(fig, d):
    """The whole dashboard on one screen (the PNG screenshot sample)."""
    header(fig, "Overview")
    kpi_row(fig, d, False, y=0.76, h=0.11)
    line_chart(fig, [0.06, 0.4, 0.42, 0.3], d)
    region_chart(fig, [0.57, 0.4, 0.4, 0.3], d, False)
    product_chart(fig, [0.1, 0.06, 0.38, 0.26], d)
    share_chart(fig, [0.6, 0.02, 0.34, 0.27], d, False)


def build(path: Path, d, mistakes: bool):
    with PdfPages(path) as pdf:
        for fn in (page1, page2):
            fig = plt.figure(figsize=(13.33, 7.5))
            fn(fig, d, mistakes)
            pdf.savefig(fig, facecolor=fig.get_facecolor())
            plt.close(fig)


def main():
    d = load()
    build(HERE / "dashboard-sales-good.pdf", d, mistakes=False)
    build(HERE / "dashboard-sales-mistakes.pdf", d, mistakes=True)
    fig = plt.figure(figsize=(13.33, 9))
    one_page(fig, d)
    fig.savefig(HERE / "dashboard-sales-screenshot.png", dpi=120, facecolor=fig.get_facecolor())
    plt.close(fig)
    print("written to", HERE)


if __name__ == "__main__":
    main()
