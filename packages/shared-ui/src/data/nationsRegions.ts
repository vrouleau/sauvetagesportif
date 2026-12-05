import nationsRegionsData from '@config/nations-regions.json'

export interface RegionDef {
  code: string
  name_fr: string
  name_en: string
}

export interface NationDef {
  code: string
  name_fr: string
  name_en: string
  regions: RegionDef[]
}

export const NATIONS: NationDef[] = nationsRegionsData.nations

export function getNationOptions(lang: 'fr' | 'en'): Array<{ value: string; label: string }> {
  return NATIONS.map((n) => ({
    value: n.code,
    label: `${n.code} - ${lang === 'fr' ? n.name_fr : n.name_en}`,
  }))
}

export function getRegionOptions(
  nationCode: string | undefined | null,
  lang: 'fr' | 'en',
): Array<{ value: string; label: string }> {
  const code = (nationCode || '').trim().toUpperCase()
  const nation = NATIONS.find((n) => n.code === code)
  const list = nation ? nation.regions : NATIONS.flatMap((n) => n.regions)
  return list.map((r) => ({
    value: r.code,
    label: `${r.code} - ${lang === 'fr' ? r.name_fr : r.name_en}`,
  }))
}
