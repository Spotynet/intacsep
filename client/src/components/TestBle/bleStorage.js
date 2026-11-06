const REGISTRY_KEY = "intacsep.ble.registry.v1";
const SIGHTINGS_KEY = "intacsep.ble.sightings.v1";
const MAX_SIGHTINGS = 200;

const readJson = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
};

const writeJson = (key, value) => {
  localStorage.setItem(key, JSON.stringify(value));
};

export const loadRegistry = () => readJson(REGISTRY_KEY, []);

export const saveRegistry = (registry) => writeJson(REGISTRY_KEY, registry);

export const upsertRegistryTag = (tag) => {
  const registry = loadRegistry().filter((t) => t.bleId !== tag.bleId);
  registry.unshift(tag);
  saveRegistry(registry);
  return registry;
};

export const removeRegistryTag = (bleId) => {
  const registry = loadRegistry().filter((t) => t.bleId !== bleId);
  saveRegistry(registry);
  return registry;
};

export const loadSightings = () => readJson(SIGHTINGS_KEY, []);

export const appendSighting = (sighting) => {
  const next = [sighting, ...loadSightings()].slice(0, MAX_SIGHTINGS);
  writeJson(SIGHTINGS_KEY, next);
  return next;
};

export const clearSightings = () => {
  writeJson(SIGHTINGS_KEY, []);
  return [];
};
