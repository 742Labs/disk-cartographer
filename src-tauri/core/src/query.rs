use super::*;
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Metric {
    #[default]
    Allocated,
    Logical,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Query {
    pub scope: u32,
    pub metric: Metric,
    pub tab: String,
    pub sort: String,
    pub descending: bool,
    pub offset: usize,
    pub limit: usize,
    pub selected: Option<u32>,
    pub search: String,
    pub extension: String,
    pub kind: String,
    pub min: String,
}
impl Default for Query {
    fn default() -> Self {
        Self {
            scope: 0,
            metric: Metric::Allocated,
            tab: "files".into(),
            sort: "size".into(),
            descending: true,
            offset: 0,
            limit: 80,
            selected: None,
            search: String::new(),
            extension: String::new(),
            kind: String::new(),
            min: "0".into(),
        }
    }
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: u32,
    pub parent: Option<u32>,
    pub name: String,
    pub path: String,
    pub relative: String,
    pub kind: String,
    pub bytes: String,
    pub logical: Option<String>,
    pub allocated: Option<String>,
    pub alias: Option<String>,
    pub identity: Option<String>,
    pub modified: Option<String>,
    pub count: String,
    pub skipped: String,
    pub reason: Option<String>,
    pub color: u32,
    pub links: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tile {
    #[serde(flatten)]
    pub item: Item,
    pub children: Vec<Tile>,
    pub group: bool,
    pub group_offset: String,
    pub active: bool,
    pub matched: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub scope: Item,
    pub selected: Option<Item>,
    pub crumbs: Vec<Item>,
    pub rows: Vec<Item>,
    pub legend: Vec<Item>,
    pub map: Vec<Tile>,
    pub total: String,
    pub matched: String,
    pub matched_count: String,
    pub direct: String,
    pub reasons: BTreeMap<Reason, String>,
    pub cancelled: bool,
    pub rank: Option<String>,
}

fn display(value: &OsStr) -> String {
    if let Some(s) = value.to_str() {
        return s.to_owned();
    }
    // Invalid byte sequences are rendered as escaped values. The lossless
    // native name remains in the arena and is used by all native actions.
    format!("{value:?}").trim_matches('"').to_owned()
}

pub(super) struct Cache {
    query: Query,
    rows: Vec<u32>,
    legend: Vec<u32>,
    matched: Vec<bool>,
    count: usize,
    bytes: u128,
    reasons: BTreeMap<Reason, String>,
    direct: u128,
    selection: Option<u32>,
    branches: HashMap<u32, Branch>,
}

struct Branch {
    visible: Vec<u32>,
    grouped: usize,
    group_matches: usize,
    positive_files: u32,
}

impl Snapshot {
    pub fn detail(&self, id: u32, metric: Metric) -> Option<Item> {
        self.nodes.get(id as usize)?;
        Some(self.item(id, metric, &self.root))
    }

    fn item(&self, id: u32, metric: Metric, base: &Path) -> Item {
        let node = self.node(id);
        let path = self.path(id).unwrap();
        let relative = path.strip_prefix(base).unwrap_or(&path);
        let known = node.kind != Kind::Skipped;
        Item {
            id,
            parent: (id != 0).then_some(node.parent),
            name: display(&node.name),
            path: display(path.as_os_str()),
            relative: display(relative.as_os_str()),
            kind: node.kind.name().to_owned(),
            bytes: node.bytes(metric).to_string(),
            logical: known.then(|| node.logical.to_string()),
            allocated: (known && node.reason != Some(ALLOCATION))
                .then(|| node.allocated.to_string()),
            alias: node
                .owner
                .map(|n| display(self.path(n).unwrap().as_os_str())),
            identity: node
                .identity
                .map(|k| format!("{:016x}:{:032x}", k.volume, u128::from_le_bytes(k.file))),
            modified: node.modified.map(|n| (n / 1_000_000).to_string()),
            count: node.count.to_string(),
            skipped: node.skipped.to_string(),
            reason: node.reason.map(str::to_owned),
            links: node.links.to_string(),
            color: node.color,
        }
    }

    fn order(&self, ids: &mut [u32], q: &Query) {
        ids.sort_unstable_by(|&a, &b| {
            let (x, y) = (self.node(a), self.node(b));
            let cmp = match q.sort.as_str() {
                "name" => x.name.cmp(&y.name),
                "modified" => x.modified.cmp(&y.modified),
                _ => x.bytes(q.metric).cmp(&y.bytes(q.metric)),
            };
            (if q.descending { cmp.reverse() } else { cmp })
                .then_with(|| x.name.cmp(&y.name))
                .then_with(|| a.cmp(&b))
        });
    }

    fn prepare(&self, q: Query, base: &Path) -> Result<Cache, String> {
        let mut rows = Vec::new();
        let mut legend = Vec::new();
        let mut direct = 0u128;
        let mut reasons = BTreeMap::new();
        let mut matched = vec![false; self.nodes.len()];
        let mut bytes = 0;
        let mut count = 0;
        let min = if q.min.is_empty() {
            0
        } else {
            q.min.parse::<u128>().map_err(|_| "Invalid byte minimum")?
        };
        let term = q.search.to_lowercase().replace('\\', "/");
        let extension = q.extension.trim_start_matches('.').to_lowercase();
        let filter = !term.is_empty() || !extension.is_empty() || !q.kind.is_empty() || min != 0;
        if !matches!(
            q.tab.as_str(),
            "files" | "folders" | "entries" | "skipped" | "search"
        ) {
            return Err("Unsupported ranking".into());
        }
        let mut stack = vec![q.scope];
        let mut folders = Vec::new();
        while let Some(id) = stack.pop() {
            let n = self.node(id);
            if n.kind == Kind::Folder {
                folders.push(id);
                stack.extend_from_slice(&n.children);
            }
            if let Some(reason) = n.reason {
                *reasons.entry(reason).or_insert(0u32) += 1;
            }
            if id == q.scope {
                if q.tab == "skipped" && n.reason.is_some() {
                    rows.push(id);
                }
                continue;
            }
            let immediate = n.parent == q.scope;
            if immediate {
                if n.kind == Kind::Folder {
                    legend.push(id);
                } else {
                    direct += n.bytes(q.metric);
                }
            }
            let hit = !filter
                || (n.bytes(q.metric) >= min
                    && (q.kind.is_empty() || q.kind == n.kind.name())
                    && (extension.is_empty()
                        || (n.kind == Kind::File
                            && Path::new(&n.name)
                                .extension()
                                .is_some_and(|v| display(v).to_lowercase() == extension)))
                    && (term.is_empty() || {
                        let full = self.path(id).unwrap();
                        display(full.strip_prefix(base).unwrap_or(&full).as_os_str())
                            .to_lowercase()
                            .replace('\\', "/")
                            .contains(&term)
                    }));
            // Sum the union of matched subtrees. Counting every row would
            // double-count a file when its containing folder also matches.
            let covered = matched[n.parent as usize];
            matched[id as usize] = hit || covered;
            if hit {
                count += 1;
                if !covered {
                    bytes += n.bytes(q.metric);
                }
                let include = match q.tab.as_str() {
                    "files" => n.kind == Kind::File,
                    "folders" => immediate && n.kind == Kind::Folder,
                    "entries" => immediate,
                    "skipped" => n.reason.is_some(),
                    _ => true,
                };
                if include {
                    rows.push(id);
                }
            }
        }
        for id in folders.into_iter().rev() {
            if self
                .node(id)
                .children
                .iter()
                .any(|&child| matched[child as usize])
            {
                matched[id as usize] = true;
            }
        }
        let by_size = Query {
            metric: q.metric,
            ..Default::default()
        };
        self.order(&mut legend, &by_size);
        legend.truncate(16);
        self.order(&mut rows, &q);
        let mut selection = rows.first().copied();
        if selection.is_none() && !filter && q.tab == "files" {
            selection = legend.first().copied();
        }
        let mut cache = Cache {
            query: q,
            rows,
            legend,
            matched,
            count,
            bytes,
            direct,
            reasons: reasons
                .into_iter()
                .map(|(k, v)| (k, v.to_string()))
                .collect(),
            selection,
            branches: HashMap::new(),
        };
        if !filter && cache.query.tab == "files" {
            self.choose_collective(&mut cache);
        }
        Ok(cache)
    }

    /// Bound geometry independently of the number of entries. The same cut
    /// is used at every azimuth, zoom and projection. Small immediate siblings
    /// represented by one parcel always remain inspectable through Entries.
    fn branch(&self, cache: &mut Cache, id: u32) -> Branch {
        let q = &cache.query;
        let scope = self.node(q.scope).bytes(q.metric);
        let mut visible = Vec::new();
        let mut grouped = 0;
        let mut group_matches = 0;
        let mut positive_files = 0;
        for &child in &self.node(id).children {
            let weight = self.node(child).bytes(q.metric);
            if weight == 0 {
                continue;
            }
            positive_files += self.node(child).count;
            if weight * 1400 >= scope {
                visible.push(child);
            } else {
                grouped += 1;
                group_matches += usize::from(cache.matched[child as usize]);
            }
        }
        self.order(
            &mut visible,
            &Query {
                metric: q.metric,
                ..Default::default()
            },
        );
        Branch {
            visible,
            grouped,
            group_matches,
            positive_files,
        }
    }

    fn choose_collective(&self, cache: &mut Cache) {
        let q = cache.query.clone();
        let mut stack = vec![q.scope];
        let mut biggest = cache
            .selection
            .map_or(0, |id| self.node(id).bytes(q.metric));
        while let Some(id) = stack.pop() {
            let n = self.node(id);
            if n.bytes(q.metric) <= biggest || n.kind != Kind::Folder {
                continue;
            }
            let branch = self.branch(cache, id);
            if branch.visible.is_empty() && branch.grouped > 1 && id != q.scope {
                biggest = n.bytes(q.metric);
                cache.selection = Some(id);
            }
            stack.extend_from_slice(&branch.visible);
            cache.branches.insert(id, branch);
        }
    }

    pub fn query(&self, q: &Query) -> Result<View, String> {
        if self
            .nodes
            .get(q.scope as usize)
            .is_none_or(|n| n.kind != Kind::Folder)
        {
            return Err("Unknown scope".into());
        }
        if q.selected.is_some_and(|id| {
            self.nodes.get(id as usize).is_none() || !self.chain(id).contains(&q.scope)
        }) {
            return Err("Selection outside this scope".into());
        }
        let base = self.path(q.scope).unwrap();
        let key = Query {
            selected: None,
            offset: 0,
            limit: 0,
            ..q.clone()
        };
        let mut lock = self.cache.lock().map_err(|_| "Query interrupted")?;
        if lock.as_ref().is_none_or(|c| c.query != key) {
            *lock = Some(self.prepare(key, &base)?);
        }
        let cache = lock.as_mut().unwrap();
        let selected = q.selected.or(cache.selection);
        let chosen = selected.map_or_else(Vec::new, |id| self.chain(id));
        let get = |&id: &u32| self.item(id, q.metric, &base);
        let mut builder = MapBuilder {
            index: self,
            cache,
            base: &base,
            chosen: &chosen,
            remaining: 3200,
        };
        let map = builder.tiles(q.scope, 0, selected == Some(q.scope));
        let mut crumbs = self.chain(q.scope);
        if crumbs.len() > 32 {
            crumbs.drain(1..crumbs.len() - 31);
        }
        Ok(View {
            scope: get(&q.scope),
            selected: selected.as_ref().map(get),
            crumbs: crumbs.iter().map(get).collect(),
            rows: cache
                .rows
                .iter()
                .skip(q.offset)
                .take(q.limit.clamp(1, 256))
                .map(get)
                .collect(),
            legend: cache.legend.iter().map(get).collect(),
            map,
            total: cache.rows.len().to_string(),
            matched: cache.bytes.to_string(),
            matched_count: cache.count.to_string(),
            direct: cache.direct.to_string(),
            reasons: cache.reasons.clone(),
            cancelled: self.cancelled,
            rank: selected
                .and_then(|id| cache.rows.iter().position(|&i| i == id))
                .map(|r| r.to_string()),
        })
    }
}

struct MapBuilder<'a> {
    index: &'a Snapshot,
    cache: &'a mut Cache,
    base: &'a Path,
    chosen: &'a [u32],
    remaining: usize,
}

impl MapBuilder<'_> {
    fn tiles(&mut self, parent: u32, depth: u8, inherited: bool) -> Vec<Tile> {
        let s = self.index;
        let metric = self.cache.query.metric;
        if !self.cache.branches.contains_key(&parent) {
            let branch = s.branch(self.cache, parent);
            self.cache.branches.insert(parent, branch);
        }
        let branch = &self.cache.branches[&parent];
        let mut ids = branch.visible.clone();
        let mut grouped = branch.grouped;
        let positive_files = branch.positive_files;
        let mut matches = branch.group_matches;
        let mut offset = ids.len();
        let host = s.node(parent);
        if let Some(&child) = self.chosen.iter().find(|&&id| {
            id != 0
                && s.node(id).parent == parent
                && s.node(id).bytes(metric) > 0
                && !ids.contains(&id)
        }) {
            ids.push(child);
            grouped -= 1;
            matches -= usize::from(self.cache.matched[child as usize]);
        }
        if ids.len() + usize::from(grouped > 0) > self.remaining {
            // Collapse this level as a whole rather than dropping bytes.
            offset = 0;
            grouped += ids.len();
            matches += ids
                .iter()
                .filter(|&&i| self.cache.matched[i as usize])
                .count();
            ids.clear();
        }
        self.remaining = self
            .remaining
            .saturating_sub(ids.len() + usize::from(grouped > 0));
        let mut tiles = Vec::new();
        let mut sum = 0;
        let mut count = 0;
        for &original in &ids {
            // A long single-child chain has identical footprints. Suppress
            // redundant contour levels while preserving a selected ancestor.
            let mut id = original;
            if depth >= 12 {
                while s.node(id).children.len() == 1 && self.chosen.last() != Some(&id) {
                    id = s.node(id).children[0];
                }
            }
            let n = s.node(id);
            let is_selected = self.chosen.last() == Some(&id);
            let active = inherited || is_selected;
            let follows = self.chosen.contains(&id);
            let children = if n.kind == Kind::Folder && depth < 26 && self.remaining > 0 {
                self.tiles(id, depth + 1, active)
            } else {
                Vec::new()
            };
            sum += n.bytes(metric);
            count += n.count;
            tiles.push(Tile {
                item: s.item(id, metric, self.base),
                group: false,
                group_offset: "0".into(),
                active: active || (children.is_empty() && follows),
                matched: self.cache.matched[id as usize],
                children,
            });
        }
        if grouped > 0 {
            let mut item = s.item(parent, metric, self.base);
            item.id = GROUP | parent;
            item.parent = Some(parent);
            item.identity = None;
            item.bytes = (host.bytes(metric) - sum).to_string();
            item.allocated = None;
            item.logical = None;
            item.count = (positive_files - count).to_string();
            if !ids.is_empty() {
                item.name = format!("{grouped} smaller entries");
            }
            let active = inherited || (ids.is_empty() && self.chosen.contains(&parent));
            tiles.push(Tile {
                item,
                group: true,
                group_offset: offset.to_string(),
                children: vec![],
                active,
                matched: matches > 0,
            });
        }
        tiles
    }
}
