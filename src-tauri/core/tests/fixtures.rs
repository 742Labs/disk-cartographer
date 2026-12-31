mod support;
use disk_core::{Metric, Query, Tile};
use std::path::Path;
use support::{fixture, Memory};

fn reconcile(tiles: &[Tile]) -> u128 {
    tiles
        .iter()
        .map(|t| {
            let weight = t.item.bytes.parse::<u128>().unwrap();
            assert!(weight > 0);
            if !t.children.is_empty() {
                assert_eq!(reconcile(&t.children), weight);
            }
            weight
        })
        .sum()
}

fn leaves<'a>(tiles: &'a [Tile], out: &mut Vec<&'a Tile>) {
    for t in tiles {
        if t.children.is_empty() {
            out.push(t);
        } else {
            leaves(&t.children, out);
        }
    }
}

#[test]
fn single_huge_file_is_visible_from_root() {
    let s = fixture(false);
    let root = s.query(&Query::default()).unwrap();
    assert_eq!(root.scope.bytes, "80000000000");
    assert_eq!(root.scope.count, "15639");
    assert_eq!(root.total, root.scope.count);
    assert_eq!(root.legend[0].name, "Projects");
    assert_eq!(root.legend[0].bytes, "52000000000");
    assert_eq!(root.legend[2].name, "Backups");
    assert_eq!(root.legend[3].name, "Notes");
    assert_eq!(root.rows[0].name, "Studio.vhdx");
    assert_eq!(root.rows[0].bytes, "48000000000");
    assert_eq!(root.rank.as_deref(), Some("0"));
    assert_eq!(reconcile(&root.map), 80_000_000_000);
    let mut parcels = vec![];
    leaves(&root.map, &mut parcels);
    let selected = root.selected.unwrap();
    assert_eq!(selected.name, "Studio.vhdx");
    assert_eq!(
        selected.path.replace('\\', "/"),
        "Documents/Projects/Studio/Builds/Windows/VMs/Archive/Studio.vhdx"
    );
    assert!(parcels
        .iter()
        .any(|tile| tile.active && tile.item.id == selected.id));
    let project = s
        .query(&Query {
            scope: root.legend[0].id,
            selected: Some(selected.id),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(project.scope.bytes, "52000000000");
    assert_eq!(project.selected.unwrap().bytes, "48000000000");
    let search = s
        .query(&Query {
            tab: "search".into(),
            search: "Studio/builds".into(),
            extension: "VHDX".into(),
            min: "48000000000".into(),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(search.matched_count, "1");
    assert_eq!(search.matched, "48000000000");
    assert_eq!(reconcile(&search.map), 80_000_000_000);
    let all = s
        .query(&Query {
            tab: "search".into(),
            search: "Projects".into(),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(all.matched, "52000000000");
    assert_eq!(all.scope.bytes, "80000000000");
    assert!(s.validate(selected.id).is_err()); // all synthetic items are inert
}

#[test]
fn collective_volume_stays_inspectable() {
    let s = fixture(true);
    let v = s.query(&Query::default()).unwrap();
    assert_eq!(v.scope.bytes, "80000000000");
    assert_eq!(v.legend[0].bytes, "52000000000");
    assert_eq!(v.scope.count, "25238");
    assert_eq!(v.rows[0].name, "Workshop.mp4");
    assert_eq!(v.rows[0].bytes, "7000000000");
    assert!(v.rows.iter().all(|i| i.kind == "file"));
    let archive = v.selected.unwrap();
    assert_eq!(archive.name, "Archive");
    assert_eq!(archive.bytes, "48000000000");
    let mut parcels = vec![];
    leaves(&v.map, &mut parcels);
    assert!(parcels.iter().any(|t| t.group
        && t.active
        && t.item.count == "9600"
        && t.item.parent == Some(archive.id)));
    assert_eq!(reconcile(&v.map), 80_000_000_000);
    let inside = s
        .query(&Query {
            scope: archive.id,
            tab: "entries".into(),
            offset: 9599,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(inside.total, "9600");
    assert_eq!(inside.rows[0].name, "Frame-9600.exr");
    let frame = inside.rows[0].id;
    let expanded = s
        .query(&Query {
            selected: Some(frame),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(reconcile(&expanded.map), 80_000_000_000);
    let mut visible = vec![];
    leaves(&expanded.map, &mut visible);
    assert!(visible.iter().any(|t| t.item.id == frame && t.active));
    assert!(visible.iter().any(|t| t.group && t.item.count == "9599"));
    let filtered = s
        .query(&Query {
            tab: "search".into(),
            search: "frame-9600".into(),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(filtered.matched_count, "1");
    assert_eq!(filtered.matched, "5000000");
    assert_eq!(filtered.selected.unwrap().id, frame);
    assert!(s
        .query(&Query {
            selected: Some(1 << 31),
            ..Default::default()
        })
        .is_err());
    assert!(s
        .query(&Query {
            scope: archive.id,
            selected: Some(v.rows[0].id),
            ..Default::default()
        })
        .is_err());
}

#[test]
fn zero_empty_unknown_and_large_counts_remain_distinct() {
    let mut data = Memory::default();
    data.put("Documents", true, 0);
    assert!(data
        .build()
        .query(&Query::default())
        .unwrap()
        .map
        .is_empty());
    data.put("Documents/zero", false, 0);
    let zero = data.build().query(&Query::default()).unwrap();
    assert!(zero.map.is_empty());
    assert_eq!(zero.rows[0].allocated.as_deref(), Some("0"));
    data.put("Documents/unknown", false, 42);
    data.nodes
        .get_mut(Path::new("Documents/unknown"))
        .unwrap()
        .as_mut()
        .unwrap()
        .allocated = None;
    data.put("Documents/a", false, u64::MAX);
    data.put("Documents/b", false, u64::MAX);
    let snap = data.build();
    let v = snap.query(&Query::default()).unwrap();
    assert_eq!(v.scope.bytes, (2 * u64::MAX as u128).to_string());
    assert_eq!(v.scope.skipped, "1");
    assert_eq!(v.rows[2].allocated, None);
    assert_eq!(v.rows[2].logical.as_deref(), Some("42"));
    let logical = snap
        .query(&Query {
            metric: Metric::Logical,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(logical.scope.bytes, (2 * u64::MAX as u128 + 42).to_string());
    assert_eq!(reconcile(&logical.map), 2 * u64::MAX as u128 + 42);
}

#[test]
fn partial_results_include_inspectable_boundaries() {
    let mut data = Memory::default();
    data.put("Documents", true, 0);
    data.put("Documents/restricted", true, 0);
    data.denied = Some("Documents/restricted".into());
    for name in ["offline", "unplugged", "gone", "bind", "cycle"] {
        let path = Path::new("Documents").join(name);
        data.put(&path, true, 0);
        let meta = data.nodes.get_mut(&path).unwrap();
        match name {
            "offline" => *meta = Err("Offline or cloud placeholder"),
            "unplugged" => *meta = Err("Device or metadata unavailable"),
            "gone" => *meta = Err("Disappeared while scanning"),
            "bind" => meta.as_mut().unwrap().mount = 2,
            "cycle" => meta.as_mut().unwrap().identity.file = 1u128.to_le_bytes(),
            _ => unreachable!(),
        }
    }
    let snap = data.build();
    let skipped = snap
        .query(&Query {
            tab: "skipped".into(),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(skipped.scope.skipped, "6");
    assert_eq!(skipped.rows.len(), 6);
    assert_eq!(skipped.reasons.len(), 6);
    assert!(skipped.rows.iter().all(|r| r.reason.is_some()));
    assert_eq!(skipped.reasons["Mount boundary"], "1");
    assert!(skipped.map.is_empty());
}

#[test]
fn deep_single_child_chain_keeps_the_dominant_file_visible() {
    let mut data = Memory::default();
    let mut dir = Path::new("Documents").to_owned();
    data.put(&dir, true, 0);
    for _ in 0..250 {
        dir.push("nested");
        data.put(&dir, true, 0);
    }
    data.put(dir.join("big.bin"), false, 1_048_576);
    let s = data.build();
    let v = s.query(&Query::default()).unwrap();
    let mut visible = vec![];
    leaves(&v.map, &mut visible);
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].item.name, "big.bin");
    assert!(visible[0].active);
}

#[test]
fn deterministic_alias_owner_across_enumeration_orders() {
    for dirs in [["a", "b", "c"], ["b", "a", "c"], ["c", "b", "a"]] {
        let mut data = Memory::default();
        data.put("Documents", true, 0);
        for name in dirs {
            let folder = Path::new("Documents").join(name);
            data.put(&folder, true, 0);
            let file = folder.join("alias");
            data.put(&file, false, 5_000_000);
            let meta = data.nodes.get_mut(&file).unwrap().as_mut().unwrap();
            meta.links = 3;
            meta.identity.file = 100u128.to_le_bytes();
        }
        let v = data.build().query(&Query::default()).unwrap();
        assert_eq!(v.scope.bytes, "5000000");
        assert_eq!(v.rows[0].relative.replace('\\', "/"), "a/alias");
        assert_eq!(v.rows[1].alias.as_ref(), Some(&v.rows[0].path));
        assert_eq!(v.rows[2].alias.as_ref(), Some(&v.rows[0].path));
    }
}
