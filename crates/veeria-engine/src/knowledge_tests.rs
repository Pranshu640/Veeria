use super::*;
use serde_json::json;

const CART: &str = "def total(items):\n    return sum(i.cost for i in items)\n\n\ndef empty():\n    a = 1\n    b = 2\n    return [a, b]\n";

fn index(files: &[(&str, &str)]) -> (tempfile::TempDir, ProjectIndex) {
    let d = tempfile::tempdir().unwrap();
    for (f, text) in files {
        let p = d.path().join(f);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }
    let mut i = ProjectIndex::new(d.path());
    i.refresh();
    (d, i)
}

fn hunk(symbol: &str, tier: &str, viewed: bool) -> Hunk {
    let mut h: Hunk = serde_json::from_value(json!({
        "id": format!("h_{symbol}"), "stepId": "s1", "symbol": symbol,
        "range": {"start": 1, "end": 1}, "oldText": "", "newText": "",
        "title": "", "reason": format!("because {symbol}"), "tags": [], "concepts": [],
        "tier": tier, "tierReason": "", "decision": "accepted"
    }))
    .unwrap();
    h.viewed_at = viewed.then_some(1);
    h
}

fn step(before: &str, after: &str, hunks: Vec<Hunk>) -> StoredProposal {
    StoredProposal {
        step: serde_json::from_value(json!({
            "id": "s1", "planId": "plan_1", "order": 1, "file": "cart.py", "intent": "", "why": "step why",
            "plannedSymbols": [], "tier": "routine", "status": "applied", "mode": "review"
        }))
        .unwrap(),
        before: before.into(),
        after: after.into(),
        hunks,
    }
}

fn land(p: &StoredProposal, known: &[Known], at: u64) -> Vec<Known> {
    let change = Change::Reviewed {
        step_id: &p.step.id,
        hunks: &p.hunks,
    };
    after_change("cart.py", &p.before, &p.after, &change, known, at)
}

fn list(known: &[Known], p: &[StoredProposal], i: &ProjectIndex, now: u64) -> Vec<CatchUpItem> {
    catch_up(known, &standings(known, i, now), p, i)
}

fn how(rows: &[Known], symbol: &str) -> Vec<How> {
    rows.iter()
        .filter(|k| k.symbol == symbol)
        .map(|k| k.how)
        .collect()
}

#[test]
fn formatting_keeps_a_fingerprint_and_python_indentation_changes_it() {
    let js = |t| fingerprint("a.js", t);
    assert_eq!(
        js("function f(a) { return a }"),
        js("function f( a ) {\n  return a\n}")
    );
    assert_ne!(
        js("function f(a) { return a }"),
        js("function f(a) { return b }")
    );
    let py = |t| fingerprint("a.py", t);
    assert_ne!(
        py("def f(a):\n    if a:\n        g()\n    h()"),
        py("def f(a):\n    if a:\n        g()\n        h()")
    );
    assert_eq!(py("def f(a):\n\n    g( a )"), py("def f(a):\n    g(a)"));
}

#[test]
fn unopened_changes_are_listed_and_opened_ones_are_not() {
    let after = CART
        .replace("sum(i.cost", "sum(i.cost * i.qty")
        .replace("b = 2", "b = 3");
    let p = step(
        CART,
        &after,
        vec![
            hunk("total", "routine", true),
            hunk("empty", "routine", false),
        ],
    );
    let known = land(&p, &[], 10);
    assert_eq!(how(&known, "total"), vec![How::Reviewed]);
    assert_eq!(how(&known, "empty"), vec![How::Skimmed]);

    let (_d, i) = index(&[("cart.py", &after)]);
    let items = list(&known, &[p], &i, 20);
    assert_eq!(items.len(), 1, "{items:?}");
    assert_eq!(items[0].symbol, "empty");
    assert_eq!(items[0].reason, CatchUpReason::Unread);
    assert_eq!(items[0].why, "because empty");
    assert_eq!(items[0].plan_id.as_deref(), Some("plan_1"));
}

#[test]
fn a_change_to_code_you_knew_says_so_and_a_rewind_clears_it() {
    let (_d, i) = index(&[("cart.py", CART)]);
    let mut known = mark(&i, "cart.py", "empty", How::Known, 5).unwrap();
    let after = CART.replace("b = 2", "b = 3");
    let p = step(CART, &after, vec![hunk("empty", "routine", false)]);
    known.extend(land(&p, &known, 10));

    let (_d2, changed) = index(&[("cart.py", &after)]);
    let items = list(&known, std::slice::from_ref(&p), &changed, 20);
    assert_eq!(items[0].reason, CatchUpReason::Changed);
    // Back to the version they knew.
    assert!(list(&known, &[p], &i, 20).is_empty());
}

#[test]
fn a_mechanical_change_carries_what_was_known() {
    let (_d, i) = index(&[("cart.py", CART)]);
    let known = mark(&i, "cart.py", "empty", How::Known, 5).unwrap();
    let after = CART.replace("b", "bb");
    let mut h = hunk("empty", "mechanical", false);
    h.auto = Some(true);
    let rows = land(&step(CART, &after, vec![h.clone()]), &known, 10);
    assert_eq!(how(&rows, "empty"), vec![How::Known]);
    // Nothing was known, so a rename is no reason to catch up.
    assert!(land(&step(CART, &after, vec![h]), &[], 10).is_empty());
}

#[test]
fn your_own_edits_never_come_back_as_unknown() {
    let after = CART.replace("b = 2", "b = 3");
    let edit = |before: &str, after: &str, known: &[Known]| {
        after_change("cart.py", before, after, &Change::ByHand, known, 10)
    };
    assert_eq!(how(&edit("", CART, &[]), "total"), vec![How::Wrote]);
    assert_eq!(how(&edit(CART, &after, &[]), "empty"), vec![How::Reviewed]);
    // A file that did not parse while typing: its functions are not "new" work.
    let broken = "def total(items:\n    return (\n";
    assert!(!how(&edit(broken, CART, &[]), "empty").contains(&How::Wrote));

    let (_d, i) = index(&[("cart.py", CART)]);
    let known = mark(&i, "cart.py", "empty", How::Right, 5).unwrap();
    let mut all = known.clone();
    all.extend(edit(CART, &after, &known));
    let (_d2, i2) = index(&[("cart.py", &after)]);
    let st = standings(&all, &i2, 20);
    let s = st[&("cart.py".to_string(), "empty".to_string())];
    assert_eq!((s.level, s.reason), (OwnLevel::Understood, None));
}

#[test]
fn a_change_from_outside_is_noticed_and_a_deleted_function_is_dropped() {
    let (_d, i) = index(&[("cart.py", CART)]);
    let mut known = mark(&i, "cart.py", "empty", How::Reviewed, 5).unwrap();
    known.extend(mark(&i, "cart.py", "total", How::Reviewed, 5).unwrap());
    let (_d2, now) = index(&[(
        "cart.py",
        "def empty():\n    x = load()\n    save(x)\n    return x\n",
    )]);
    let items = list(&known, &[], &now, 20);
    assert_eq!(items.len(), 1);
    assert_eq!(
        (items[0].reason, items[0].tier),
        (CatchUpReason::Outside, None)
    );
}

#[test]
fn a_missed_question_comes_back_the_next_day_until_it_is_answered() {
    let (_d, i) = index(&[("cart.py", CART)]);
    let mut known = mark(&i, "cart.py", "empty", How::Read, 5).unwrap();
    known.extend(mark(&i, "cart.py", "empty", How::Missed, 6).unwrap());
    assert!(list(&known, &[], &i, 100).is_empty());
    let day = 24 * 60 * 60 * 1000;
    assert_eq!(list(&known, &[], &i, day)[0].reason, CatchUpReason::Missed);
    known.extend(mark(&i, "cart.py", "empty", How::Right, day).unwrap());
    assert!(list(&known, &[], &i, day * 3).is_empty());
}

#[test]
fn putting_it_off_lasts_until_the_code_changes() {
    let (_d, i) = index(&[("cart.py", CART)]);
    let first = step("", CART, vec![hunk("empty", "routine", false)]);
    let mut known = land(&first, &[], 1);
    known.extend(mark(&i, "cart.py", "empty", How::Later, 2).unwrap());
    assert!(list(&known, &[], &i, 20).is_empty());
    let after = CART.replace("b = 2", "b = 3");
    known.extend(land(
        &step(CART, &after, vec![hunk("empty", "routine", false)]),
        &known,
        10,
    ));
    let (_d2, i2) = index(&[("cart.py", &after)]);
    assert_eq!(list(&known, &[], &i2, 20)[0].reason, CatchUpReason::Unread);
}

#[test]
fn risky_and_widely_used_code_comes_first_and_tests_never_do() {
    let body = "    a = 1\n    b = 2\n    return a + b\n";
    let lib = format!("def quiet():\n{body}\n\ndef used():\n{body}\n\ndef risky():\n{body}");
    let main = "from cart import used\n\ndef one():\n    used()\n\ndef two():\n    used()\n";
    let (_d, i) = index(&[
        ("cart.py", &lib),
        ("main.py", main),
        ("tests/test_cart.py", &lib),
    ]);
    let p = step(
        "",
        &lib,
        vec![
            hunk("quiet", "routine", false),
            hunk("used", "routine", false),
            hunk("risky", "risky", true),
        ],
    );
    let mut known = land(&p, &[], 1);
    // Reviewed risky code is known; pretend it was missed on a question instead.
    known.retain(|k| k.symbol != "risky");
    let mut risky = known[0].clone();
    risky.symbol = "risky".into();
    risky.hash = fingerprint("cart.py", &function(&i, "cart.py", "risky").unwrap().text);
    known.push(risky);
    let test: Vec<Known> = known
        .iter()
        .map(|k| Known {
            file: "tests/test_cart.py".into(),
            ..k.clone()
        })
        .collect();
    known.extend(test);
    let names: Vec<String> = list(&known, &[p], &i, 20)
        .into_iter()
        .map(|i| i.symbol)
        .collect();
    assert_eq!(names, ["risky", "used", "quiet"]);
}

#[test]
fn a_nested_function_is_read_with_the_one_around_it() {
    let src = "function outer(a) {\n  function inner(b) {\n    const c = b + 1;\n    return c;\n  }\n  return inner(a);\n}\n";
    let (_d, i) = index(&[("a.js", src)]);
    let mut h = hunk("outer", "routine", false);
    h.new_text = src.into();
    let change = Change::Reviewed {
        step_id: "s1",
        hunks: &[h],
    };
    let mut known = after_change("a.js", "", src, &change, &[], 1);
    let items = list(&known, &[], &i, 2);
    assert_eq!(
        items.iter().map(|i| i.symbol.as_str()).collect::<Vec<_>>(),
        ["outer"]
    );
    known.extend(mark(&i, "a.js", "outer", How::Read, 3).unwrap());
    assert!(list(&known, &[], &i, 4).is_empty());
}

#[test]
fn new_code_starts_with_what_the_project_runs_through() {
    let body = |calls: &str| {
        format!("  const a = 1;\n  const b = 2;\n  const c = 3;\n{calls}  return a + b + c;\n")
    };
    let core = format!(
        "export function placeOrder(o) {{\n{}}}\nexport function pad(s) {{\n  return s;\n}}\n",
        body("  checkStock(o);\n  chargeCard(o);\n")
    );
    let helpers = format!(
        "export function checkStock(o) {{\n{}}}\nexport function chargeCard(o) {{\n{}}}\nfunction map(x) {{\n{}}}\n",
        body(""),
        body(""),
        body("")
    );
    let page = |n: &str| {
        format!("export function {n}(o) {{\n  chargeCard(o);\n  pad(o);\n  o.items.map(pad);\n  o.rows.map(pad);\n  return placeOrder(o);\n}}\n")
    };
    let (cart, admin) = (page("cartPage"), page("adminPage"));
    let test = page("placesOrders");
    let (_d, i) = index(&[
        ("src/order.js", &core),
        ("src/helpers.js", &helpers),
        ("src/cart.js", &cart),
        ("src/admin.js", &admin),
        ("tests/order.test.js", &test),
    ]);
    let names = |skip: &str| -> Vec<String> {
        start_here(&i, |_, s| s == skip)
            .into_iter()
            .map(|i| format!("{} {}", i.symbol, i.callers))
            .collect()
    };
    // Not `pad` (too small), not `map` (a list's own), and calls from tests don't count.
    assert_eq!(names(""), ["placeOrder 2", "chargeCard 3"]);
    assert_eq!(names("placeOrder"), ["chargeCard 3"]);
}
