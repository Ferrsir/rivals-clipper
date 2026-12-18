#!/usr/bin/env python3
"""SixStack ECON-01 unit-economics calculator (stdlib only, no network).

Usage:
  python3 scripts/econ-model.py                      # base case, markdown tables
  python3 scripts/econ-model.py --case low|base|high
  python3 scripts/econ-model.py --set price_month=4.99 --set pay_rate=0.02
  python3 scripts/econ-model.py --assumptions my.json   # JSON overrides
  python3 scripts/econ-model.py --dump-assumptions
  python3 scripts/econ-model.py --update-doc docs/product/economics-2026-12.md
  python3 scripts/econ-model.py --check docs/product/economics-2026-12.md

All money is USD per month. Inputs tagged SRC in the doc come from dated public
price pages; everything else is an owner-reviewable assumption, not a measurement.
Two architectures are compared for the same user base:
  local  = current product: clips stay on the user's PC; servers only host
           downloads/updates, licence/auth and payments.
  cloud  = local + optional uploads/sharing (transcode, storage, egress,
           moderation, server-side tagging) + community web ads.
"""
import argparse, copy, json, re, sys

A = dict(
    # --- population funnel (assumptions) ---
    scenarios=[100, 1_000, 10_000, 100_000, 1_000_000],  # registered users
    mau_ratio={"100": 0.60, "1000": 0.50, "10000": 0.40, "100000": 0.30, "1000000": 0.25},
    dau_mau=0.30,        # DAU as fraction of MAU
    pay_rate=0.03,       # paying subscribers as fraction of MAU
    # --- pricing (assumption inside brief range 4.99-9.99; NOT a decision) ---
    price_month=6.99, price_year=59.99, annual_share=0.40,
    # --- payments (SRC stripe.com/pricing, 2026-12-17): 2.9% + $0.30; Billing 0.7% ---
    card_pct=0.029, card_fixed=0.30, billing_pct=0.007,
    # --- clip / cloud usage (assumptions) ---
    share_rate=0.15,         # fraction of MAU who upload any clip in a month (cloud arch)
    clips_free=6, clips_pro=15, pro_share_rate=0.50,   # uploads per sharer per month
    clip_seconds=30, bitrate_mbps=6.0, preview_mb=1.0, # shared 1080p transcode + thumb/preview
    views_per_clip=12, watch_fraction=0.8,
    retention_free_months=3, retention_pro_months=12,
    # --- infrastructure unit prices ---
    # SRC R2 (developers.cloudflare.com/r2/pricing, 2026-12-17): $0.0185/GB-mo standard
    storage_gb_month=0.0185,
    # SRC Bunny standard network EU/NA $0.01/GB (bunny.net/pricing/cdn, 2026-12-17);
    # R2 direct egress is $0 but we keep a CDN-priced default as the conservative case.
    egress_gb=0.01,
    # SRC AWS MediaConvert basic tier US East (Ohio) $0.0075/normalised min x2 HD AVC = $0.015/min
    transcode_per_output_min=0.015,
    # SRC AWS Rekognition ~$0.0010/image (pricing examples, 2026-12-17)
    moderation_frames_per_clip=6, moderation_per_image=0.0010,
    human_review_rate=0.01, human_review_cost=0.25,      # assumption: 1% of uploads, $0.25/review
    # SRC platform.claude.com pricing 2026-12-17: Haiku 5.5 $0.10/$0.50, Sonnet 5.5 $2/$10 per MTok
    tag_in_tokens=12_000, tag_out_tokens=300, tag_in_per_mtok=0.10, tag_out_per_mtok=0.50,
    edit_in_tokens=20_000, edit_out_tokens=2_000, edit_in_per_mtok=2.0, edit_out_per_mtok=10.0,
    pro_edits_per_month=10, free_edits_per_month=1,
    # --- local-first server footprint (assumptions) ---
    installer_mb=150, updates_per_month_per_mau=0.8,
    fixed_base_local=10.0, fixed_per_mau_local=0.002,    # site, update feed, licence/auth, backups
    fixed_base_cloud=40.0, fixed_per_mau_cloud=0.012,    # + database, queue, observability, API
    # --- support (assumption; excludes founder time) ---
    tickets_per_mau_local=0.010, tickets_per_mau_cloud=0.020, cost_per_ticket=2.50,
    # --- ads (assumption; never during gameplay/recording; free users only) ---
    ad_impr_per_free_mau_local=4, ad_impr_per_free_mau_cloud=30,
    ecpm=2.00, adblock=0.35, fill=0.70,
)

CASES = {
    "low":  dict(pay_rate=0.015, share_rate=0.25, ecpm=0.50, views_per_clip=25),
    "base": {},
    "high": dict(pay_rate=0.05, share_rate=0.10, ecpm=4.00, views_per_clip=8),
}
# "low/high" describe revenue pessimism/optimism: low = few payers, heavy cloud use.


def money(x):
    s = f"{abs(x):,.0f}" if abs(x) >= 100 else f"{abs(x):,.2f}"
    return ("-$" if x < 0 else "$") + s


def calc(a, registered, arch, pay_rate=None):
    pr = a["pay_rate"] if pay_rate is None else pay_rate
    mau = registered * a["mau_ratio"][str(registered)]
    dau = mau * a["dau_mau"]
    paying = mau * pr
    free = mau - paying
    cloud = arch == "cloud"
    # revenue
    pm = a["price_month"]; py = a["price_year"] / 12
    ann = a["annual_share"]
    gross_sub = paying * ((1 - ann) * pm + ann * py)
    fees = paying * ((1 - ann) * (a["card_pct"] * pm + a["card_fixed"])
                     + ann * (a["card_pct"] * a["price_year"] + a["card_fixed"]) / 12
                     + a["billing_pct"] * ((1 - ann) * pm + ann * py))
    impr = a["ad_impr_per_free_mau_cloud" if cloud else "ad_impr_per_free_mau_local"]
    ads = free * impr * (1 - a["adblock"]) * a["fill"] * a["ecpm"] / 1000
    # costs
    c = {}
    tag = (a["tag_in_tokens"] * a["tag_in_per_mtok"] + a["tag_out_tokens"] * a["tag_out_per_mtok"]) / 1e6
    edit = (a["edit_in_tokens"] * a["edit_in_per_mtok"] + a["edit_out_tokens"] * a["edit_out_per_mtok"]) / 1e6
    c["pro_ai_edits"] = (paying * a["pro_edits_per_month"] + free * a["free_edits_per_month"]) * edit
    c["installer_egress"] = mau * a["updates_per_month_per_mau"] * a["installer_mb"] / 1024 * a["egress_gb"]
    c["fixed_infra"] = a["fixed_base_cloud" if cloud else "fixed_base_local"] + \
        mau * a["fixed_per_mau_cloud" if cloud else "fixed_per_mau_local"]
    c["support"] = mau * a["tickets_per_mau_cloud" if cloud else "tickets_per_mau_local"] * a["cost_per_ticket"]
    c["payment_fees"] = fees
    uploads = 0.0
    if cloud:
        up_free = free * a["share_rate"] * a["clips_free"]
        up_pro = paying * a["pro_share_rate"] * a["clips_pro"]  # pro_share_rate = fraction of payers who upload
        uploads = up_free + up_pro
        clip_mb = a["clip_seconds"] * a["bitrate_mbps"] / 8
        stored_gb = (up_free * a["retention_free_months"] + up_pro * a["retention_pro_months"]) * (clip_mb + a["preview_mb"]) / 1024
        c["storage"] = stored_gb * a["storage_gb_month"]
        c["view_egress"] = uploads * a["views_per_clip"] * clip_mb * a["watch_fraction"] / 1024 * a["egress_gb"]
        c["transcode"] = uploads * a["clip_seconds"] / 60 * a["transcode_per_output_min"]
        c["moderation"] = uploads * (a["moderation_frames_per_clip"] * a["moderation_per_image"]
                                     + a["human_review_rate"] * a["human_review_cost"])
        c["server_tagging"] = uploads * tag
        stored_gb_out = stored_gb
    else:
        stored_gb_out = 0.0
    cost = sum(c.values())
    rev = gross_sub + ads
    return dict(registered=registered, mau=mau, dau=dau, paying=paying, uploads=uploads,
                stored_gb=stored_gb_out, gross_sub=gross_sub, ads=ads, rev=rev, cost=cost,
                net=rev - cost, parts=c)


def breakeven(a, registered, arch):
    """Smallest paying fraction of MAU (0..1) giving net >= 0, or None."""
    if calc(a, registered, arch, 1.0)["net"] < 0:
        return None
    lo, hi = 0.0, 1.0
    for _ in range(60):
        mid = (lo + hi) / 2
        if calc(a, registered, arch, mid)["net"] >= 0:
            hi = mid
        else:
            lo = mid
    return hi


def tables(a, label):
    out = []
    for arch, title in (("local", "Local-first (current)"), ("cloud", "Local + optional cloud/community")):
        out.append(f"**{title} — {label} case**\n")
        out.append("| Registered | MAU | DAU | Paying | Sub revenue | Ads | Total cost | Net / month | Cost per MAU | Break-even paying % of MAU |")
        out.append("|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
        for r in a["scenarios"]:
            x = calc(a, r, arch)
            be = breakeven(a, r, arch)
            bes = "n/a (>100%)" if be is None else f"{be*100:.2f}%"
            out.append(f"| {r:,} | {x['mau']:,.0f} | {x['dau']:,.0f} | {x['paying']:,.0f} | {money(x['gross_sub'])} | "
                       f"{money(x['ads'])} | {money(x['cost'])} | {money(x['net'])} | "
                       f"{money(x['cost']/x['mau'])} | {bes} |")
        out.append("")
    # cost breakdown at 10k and 1M for the cloud arch
    out.append(f"**Cost breakdown per month, cloud architecture — {label} case**\n")
    keys = ["fixed_infra", "support", "payment_fees", "pro_ai_edits", "installer_egress",
            "storage", "view_egress", "transcode", "moderation", "server_tagging"]
    out.append("| Registered | " + " | ".join(k.replace("_", " ") for k in keys) + " | stored GB |")
    out.append("|---:|" + "---:|" * (len(keys) + 1))
    for r in a["scenarios"]:
        x = calc(a, r, "cloud")
        out.append(f"| {r:,} | " + " | ".join(money(x["parts"].get(k, 0.0)) for k in keys) + f" | {x['stored_gb']:,.0f} |")
    out.append("")
    return "\n".join(out)


def build(a_over, case_names):
    blocks = []
    for name in case_names:
        a = copy.deepcopy(A); a.update(CASES[name]); a.update(a_over)
        blocks.append(tables(a, name))
    return "\n".join(blocks).rstrip() + "\n"


BEGIN, END = "<!-- econ-model:begin -->", "<!-- econ-model:end -->"


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--case", choices=list(CASES) + ["all"], default="all")
    p.add_argument("--assumptions"); p.add_argument("--set", action="append", default=[])
    p.add_argument("--dump-assumptions", action="store_true")
    p.add_argument("--update-doc"); p.add_argument("--check")
    ns = p.parse_args()
    over = {}
    if ns.assumptions:
        over.update(json.load(open(ns.assumptions)))
    for kv in ns.set:
        k, v = kv.split("=", 1)
        over[k] = json.loads(v)
    if ns.dump_assumptions:
        print(json.dumps(A, indent=2)); return
    cases = ["low", "base", "high"] if ns.case == "all" else [ns.case]
    text = build(over, cases)
    if ns.update_doc or ns.check:
        path = ns.update_doc or ns.check
        doc = open(path).read()
        m = re.search(re.escape(BEGIN) + r"\n(.*?)" + re.escape(END), doc, re.S)
        if not m:
            sys.exit(f"markers missing in {path}")
        if ns.check:
            sys.exit(0 if m.group(1) == text else "doc output differs from model; run --update-doc")
        open(path, "w").write(doc[:m.start(1)] + text + doc[m.end(1):])
        return
    print(text)


if __name__ == "__main__":
    main()
