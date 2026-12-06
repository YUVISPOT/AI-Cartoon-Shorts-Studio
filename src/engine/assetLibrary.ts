import type { ShotPlan, VisualAssetRef } from '../shared/types';

export type VisualAssetSource = 'catalog' | 'procedural' | 'ai_image';

export interface VisualAssetDef {
  id: string;
  name: string;
  category: 'character' | 'animal' | 'prop' | 'vehicle' | 'building' | 'crowd' | 'environment';
  description: string;
  source?: VisualAssetSource;
  localPath?: string;
  imageUrl?: string;
  svgData?: string;
  tags: string[];
  quantity?: number;
  scale?: number;
  status?: 'ready' | 'pending' | 'error';
  error?: string;
  prompt?: string;
  createdAt?: string;
  updatedAt?: string;
}

export function buildStableAssetId(category: VisualAssetDef['category'], key: string): string {
  const slug = String(key || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `asset_${category}_${slug || 'item'}`;
}

export const STANDARD_ASSET_CATALOG: VisualAssetDef[] = [
  {
    id: 'asset_pig',
    name: 'Cartoon Pig',
    category: 'animal',
    description: 'Pink cartoon pig with snout and curly tail',
    source: 'procedural',
    tags: ['pig', 'animal', 'farm', 'casualty'],
  },
  {
    id: 'asset_rifle',
    name: '19th Century Rifle / Musket',
    category: 'prop',
    description: 'Historical firearm prop with wooden stock and steel barrel',
    source: 'procedural',
    tags: ['rifle', 'musket', 'shotgun', 'pistol', 'firearm', 'prop', 'shot'],
  },
  {
    id: 'asset_potato_patch',
    name: 'Potato Patch & Crops',
    category: 'environment',
    description: 'Agricultural field with green potato rows and soil mounds',
    source: 'procedural',
    tags: ['potato', 'patch', 'potato_patch', 'farm', 'crops', 'field'],
  },
  {
    id: 'asset_warship',
    name: 'Historical Warship',
    category: 'vehicle',
    description: '19th-century naval warship with wooden hull, smokestack, and masts',
    source: 'procedural',
    tags: ['warship', 'ship', 'navy', 'fleet', 'boat'],
  },
  {
    id: 'asset_military_tent',
    name: 'Military Camp Tent',
    category: 'building',
    description: 'Canvas military encampment tent with poles and faction pennant',
    source: 'procedural',
    tags: ['tent', 'camp', 'military', 'army'],
  },
  {
    id: 'asset_soldier_corps',
    name: 'Soldier Formation / Army',
    category: 'crowd',
    description: 'Group formation of uniformed soldiers with rifles',
    source: 'procedural',
    tags: ['soldiers', 'army', 'crowd', 'troops', 'american_soldier', 'british_soldier'],
  },
  {
    id: 'asset_emperor_doc',
    name: 'Imperial Signature Document',
    category: 'prop',
    description: 'Formal historical treaty document with wax seal and quill',
    source: 'procedural',
    tags: ['document', 'treaty', 'signature', 'quill', 'emperor', 'prop'],
  },
  {
    id: 'asset_desk',
    name: 'Treaty Writing Desk',
    category: 'building',
    description: 'Wooden writing desk with parchment treaty, inkwell, and quill',
    source: 'procedural',
    tags: ['desk', 'table', 'office', 'treaty', 'signature'],
  },
  {
    id: 'asset_flag',
    name: 'National Flag Banner',
    category: 'prop',
    description: 'Wooden flagpole with faction banner fluttering in the breeze',
    source: 'procedural',
    tags: ['flag', 'banner', 'claim', 'island'],
  },
  {
    id: 'asset_cannon',
    name: 'Coastal Field Cannon',
    category: 'prop',
    description: 'Wheeled iron field cannon on timber carriage',
    source: 'procedural',
    tags: ['cannon', 'field_gun', 'war', 'fort'],
  },
  {
    id: 'asset_american_soldier',
    name: 'American Infantry Soldier',
    category: 'character',
    description: 'Uniformed US blue-coat infantry soldier with kepi cap and rifle',
    source: 'procedural',
    tags: ['american', 'soldier', 'blue', 'infantry'],
  },
  {
    id: 'asset_british_soldier',
    name: 'British Redcoat Soldier',
    category: 'character',
    description: 'Uniformed British redcoat soldier with tall shako hat and rifle',
    source: 'procedural',
    tags: ['british', 'soldier', 'redcoat', 'shako'],
  },
  {
    id: 'asset_german_emperor',
    name: 'German Emperor Figure',
    category: 'character',
    description: 'Regal bearded emperor in royal coat, golden sash, and crown',
    source: 'procedural',
    tags: ['emperor', 'german', 'royal', 'crown', 'arbitrator'],
  },
  {
    id: 'asset_shopping_cart',
    name: 'Wireframe 3D Shopping Cart',
    category: 'prop',
    description: 'Chrome grocery shopping cart with red handle and spinning wheels',
    source: 'procedural',
    tags: ['shopping_cart', 'cart', 'supermarket', 'grocery'],
  },
  {
    id: 'asset_supermarket_shelf',
    name: 'Stocked Supermarket Gondola Shelf',
    category: 'building',
    description: 'Multi-tier retail grocery shelf stocked with 3D boxes, cans, and bottles',
    source: 'procedural',
    tags: ['shelf', 'aisle', 'supermarket', 'grocery', 'store'],
  },
  {
    id: 'asset_checkout_counter',
    name: 'Supermarket Checkout Counter',
    category: 'building',
    description: 'Retail checkout lane with conveyor belt and cash register',
    source: 'procedural',
    tags: ['checkout_counter', 'checkout', 'register', 'supermarket'],
  },
];

export class AssetLibraryStore {
  private assets = new Map<string, VisualAssetDef>();

  constructor() {
    for (const a of STANDARD_ASSET_CATALOG) {
      this.assets.set(a.id, { ...a, status: 'ready' });
    }
  }

  getAsset(id: string): VisualAssetDef | undefined {
    return this.assets.get(id);
  }

  registerAsset(def: VisualAssetDef): VisualAssetDef {
    const next: VisualAssetDef = {
      ...def,
      source: def.source || 'procedural',
      status: def.status || 'ready',
      updatedAt: def.updatedAt || new Date().toISOString(),
    };
    this.assets.set(next.id, next);
    return next;
  }

  findMatchingAsset(query: string, category?: VisualAssetDef['category']): VisualAssetDef | undefined {
    const lower = query.toLowerCase().trim();
    if (!lower) return undefined;
    const direct = this.assets.get(lower);
    if (direct && (!category || direct.category === category)) return direct;

    for (const a of this.assets.values()) {
      if (category && a.category !== category) continue;
      if (
        a.id.toLowerCase() === lower ||
        a.name.toLowerCase() === lower ||
        a.tags.some((t) => t.toLowerCase() === lower)
      ) {
        return a;
      }
    }
    return this.findAssetsByTag(lower, category)[0];
  }

  registerOrReuse(
    key: string,
    create: () => Omit<VisualAssetDef, 'id'> & { id?: string }
  ): { asset: VisualAssetDef; reused: boolean } {
    const existing = this.findMatchingAsset(key);
    if (existing) {
      return { asset: existing, reused: true };
    }
    const built = create();
    const id = built.id || buildStableAssetId(built.category, key);
    const byId = this.assets.get(id);
    if (byId) {
      return { asset: byId, reused: true };
    }
    const created = this.registerAsset({
      ...built,
      id,
      createdAt: new Date().toISOString(),
    });
    return { asset: created, reused: false };
  }

  findAssetsByTag(tag: string, category?: VisualAssetDef['category']): VisualAssetDef[] {
    const results: VisualAssetDef[] = [];
    const lower = tag.toLowerCase();
    for (const a of this.assets.values()) {
      if (category && a.category !== category) continue;
      if (a.tags.some((t) => t.toLowerCase().includes(lower)) || a.name.toLowerCase().includes(lower)) {
        results.push(a);
      }
    }
    return results;
  }

  listAll(): VisualAssetDef[] {
    return Array.from(this.assets.values());
  }

  registerGeneratedPropAsset(params: {
    id: string;
    name: string;
    category?: 'prop' | 'furniture' | 'vehicle' | 'structure' | 'foliage';
    description: string;
    promptHash?: string;
    localPath?: string;
    tags?: string[];
  }): VisualAssetDef {
    const assetCat: VisualAssetDef['category'] =
      params.category === 'vehicle'
        ? 'vehicle'
        : params.category === 'structure'
          ? 'building'
          : params.category === 'foliage'
            ? 'environment'
            : 'prop';
    return this.registerAsset({
      id: params.id,
      name: params.name,
      category: assetCat,
      description: params.description,
      source: 'procedural',
      localPath: params.localPath,
      tags: Array.from(
        new Set([
          'generated_prop',
          params.name.toLowerCase(),
          ...(params.promptHash ? [params.promptHash] : []),
          ...(params.tags || []),
        ])
      ),
      status: 'ready',
    });
  }

  collectAssetsForPlan(plan: ShotPlan): VisualAssetRef[] {
    const refs = new Map<string, VisualAssetRef>();
    const addKey = (key: string, fallbackName: string, category: VisualAssetDef['category']) => {
      const { asset } = this.registerOrReuse(key, () => ({
        name: fallbackName,
        category,
        description: `Reusable ${category} asset for ${fallbackName}`,
        source: 'procedural',
        tags: [key.toLowerCase()],
      }));
      refs.set(asset.id, {
        id: asset.id,
        name: asset.name,
        category: asset.category,
        source: asset.source || 'procedural',
        localPath: asset.localPath,
      });
    };

    for (const ch of plan.characters || []) {
      const sp = ch.outfit?.species || 'human';
      if (sp !== 'human') {
        addKey(sp, ch.name, 'animal');
      }
    }
    for (const m of plan.proceduralModels || []) {
      if (m.id?.startsWith('genprop_') || m.promptHash) {
        this.registerGeneratedPropAsset({
          id: m.id,
          name: m.name,
          category: m.category,
          description: m.description,
          promptHash: m.promptHash,
        });
      }
    }
    for (const shot of plan.shots || []) {
      for (const act of shot.actors || []) {
        if (act.prop) addKey(act.prop, act.prop, 'prop');
      }
      for (const crowd of shot.crowds || []) {
        addKey('soldiers', crowd.label || 'Soldier Formation', 'crowd');
      }
      for (const obj of shot.sceneObjects || []) {
        const cat: VisualAssetDef['category'] =
          obj.kind === 'warship' || obj.kind === 'boat' || obj.modelSpec?.category === 'vehicle'
            ? 'vehicle'
            : obj.kind === 'tent' || obj.kind === 'camp' || obj.kind === 'desk' || obj.modelSpec?.category === 'structure'
            ? 'building'
            : obj.kind === 'potato_patch' || obj.kind === 'crops' || obj.modelSpec?.category === 'foliage'
            ? 'environment'
            : 'prop';
        addKey(obj.assetId || obj.modelId || obj.kind, obj.label || obj.modelSpec?.name || obj.kind, cat);
      }
    }
    return Array.from(refs.values());
  }
}

export const globalAssetLibrary = new AssetLibraryStore();
