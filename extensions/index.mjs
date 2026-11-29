import {packages} from '../src/archetypes/index.mjs';
import {ArchetypeRegistry, defaultCapabilities} from '../src/core/registry.mjs';
import * as cardGame from './card-game/runtime.mjs';
import * as towerDefense from './tower-defense/runtime.mjs';
import * as platformer from './platformer/runtime.mjs';
import * as waterSort from './water-sort/runtime.mjs';

export const registry = new ArchetypeRegistry(defaultCapabilities());
for (const pkg of [...Object.values(packages), waterSort, platformer, cardGame, towerDefense]) registry.register(pkg);

export const getArchetype = id => registry.get(id);
