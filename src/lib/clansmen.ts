// The clan's people, read from the clan's Discord server while the site builds: each Fylki's members (everyone who has
// the role set for that Fylki in the site panel) and a profile for every Clansman, with their ranks, medals and other
// games taken from their roles. The site rebuilds every hour, so a role given or taken away shows within the hour.
// The clan's bot reads the server with the DISCORD_BOT_TOKEN secret in GitHub; without it, or when Discord does not
// answer, the lists and profiles stay out. Pictures are copied into the site, so visitors' browsers never ask Discord.
import { createHash } from 'node:crypto';
import { plainName } from './names';
import { CLANSMAN_ROLE_ID, DISCORD_GUILD_ID, PROFILE_SECTIONS, UNLISTED, folk, fylki, shieldwall, tiers, type FylkiLeadership, type Member, type Rank } from '../data/clan';

// Overridable only to try the lists against a pretend Discord.
const API: string = import.meta.env.DISCORD_API ?? 'https://discord.com/api/v10';
const CDN: string = import.meta.env.DISCORD_CDN ?? 'https://cdn.discordapp.com';
// Discord asks every caller to name itself.
const AGENT = 'DiscordBot (https://volsungclan.com, 1)';
const PICTURE = 96;
const MEDAL = 64;
const PAGE = 1000;

type GuildMember = {
  user: { id: string; username: string; global_name?: string | null; avatar?: string | null; bot?: boolean };
  nick?: string | null;
  avatar?: string | null;
  roles: string[];
  joined_at?: string | null;
};

type GuildRole = { id: string; name: string; position: number; color?: number; icon?: string | null; unicode_emoji?: string | null };

export type Clansman = {
  id: string;
  /** Their nickname on the clan's server, else their Discord name. */
  name: string;
  /** Their Discord picture, copied into the site; missing when it could not be copied. */
  picture?: string;
};

/** A medal is a role in the Medals section of the server's roles. */
export type Medal = {
  name: string;
  /** The role's own icon, copied into the site. */
  icon?: string;
  /** The emoji a role can show instead of an icon. */
  emoji?: string;
  /** The role's colour, as #rrggbb. */
  color?: string;
};

export type Profile = Clansman & {
  /** The name without the marks and rank tags in front of it, such as "‹ [Lǫgmaðr] ", for the page's heading. */
  plainName: string;
  /** The slug of their Fylki. */
  fylki?: string;
  /** Their ranks on the Ranks page, found by role name, highest first, after the one in their nickname. */
  ranks: Rank[];
  medals: Medal[];
  /** Roles in the Other Games section. */
  games: string[];
  /** When they joined the clan's server. */
  joined?: string;
  /** Their nickname, Discord name and username folded (see fold), to find them by a name written in the site panel. */
  keys: string[];
  /** A Thegn on Discord (the role, or [Thegn] in their nickname), so their Fylki page shows them among its Thegns. */
  thegn: boolean;
};

type Lists = { byRole: Map<string, Profile[]>; profiles: Profile[]; pictures: Map<string, Buffer> };

let loaded: Promise<Lists | null> | undefined;
const lists = () => (loaded ??= read(import.meta.env.DISCORD_BOT_TOKEN));

/** Everyone with the role, sorted by name. Null when the lists cannot be read, so the page leaves them out. */
export async function clansmenWith(role?: string): Promise<Profile[] | null> {
  if (!role) return null;
  const all = await lists();
  return all ? (all.byRole.get(role) ?? []) : null;
}

/** A profile for everyone with the Clansman role or a Fylki's role, sorted by name; empty when Discord cannot be read. */
export async function profiles(): Promise<Profile[]> {
  return (await lists())?.profiles ?? [];
}

/** The copied pictures by file name, served from /img/members/ (members) and /img/medals/ (medal icons). */
export async function memberPictures(folder: 'members' | 'medals'): Promise<[string, Buffer][]> {
  return [...((await lists())?.pictures ?? [])].filter(([name]) => name.startsWith(`${folder}/`)).map(([name, file]) => [name.slice(folder.length + 1), file]);
}

/** Someone named in an LS, with the Clansman found for them on Discord. */
export type Placed = Member & { id?: string; picture?: string };

/**
 * Finds the people of an LS on Discord: by the Discord ID set for them in the site panel, else by their name among
 * `first` (the unit's own people), then among everyone. Also says which Clansmen were found, so the member list
 * under the LS can leave them out.
 *
 * With `fromDiscord` (a Fylki page), the ranks on Discord decide the LS, so it follows promotions and retirements
 * without the panel: Leadership holds the unit's people whose rank is in the Óð-Ræði or Aðal tier, Thegns those with
 * the Thegn role or tag, Merkismaðr and Hirðmaðr those with that rank. Someone named in the panel moves to the part
 * their rank fits, or out of the LS into the member list when it fits none (such as a Mannaforað); the panel keeps
 * their picture and what follows " · " in their title, such as "Leader of Kattegat". Leadership is in rank order.
 * Someone the panel names but Discord does not find stays as the panel has them.
 */
export async function withDiscord(unit: string, ls: FylkiLeadership, first: Profile[] = [], fromDiscord = false): Promise<{ ls: Record<keyof FylkiLeadership, Placed[]>; found: Set<string> }> {
  const everyone = await profiles();
  const missing: string[] = [];
  const whoIs = (m: Member) => {
    const id = m.discord?.trim();
    const key = fold(m.name);
    return id ? everyone.find((p) => p.id === id) : (first.find((p) => p.keys.includes(key)) ?? everyone.find((p) => p.keys.includes(key)));
  };
  const parts = Object.keys(ls) as (keyof FylkiLeadership)[];
  const placed = Object.fromEntries(parts.map((part) => [part, [] as Placed[]])) as Record<keyof FylkiLeadership, Placed[]>;
  const found = new Set<string>();
  const moves: string[] = [];
  for (const part of parts) {
    for (const m of ls[part]) {
      const who = whoIs(m);
      if (!who) {
        missing.push(m.name);
        placed[part].push(m);
        continue;
      }
      if (found.has(who.id)) continue;
      const fits = fromDiscord ? lsPartOf(who) : part;
      if (!fits) {
        moves.push(`${m.name} out (${who.ranks[0]?.name ?? 'no rank'})`);
        continue;
      }
      if (fits !== part) moves.push(`${m.name} to ${fits}`);
      found.add(who.id);
      // Leadership shows the rank they hold on Discord now, keeping what the panel adds after it.
      const extra = m.title?.split(' · ').slice(1).join(' · ');
      const title = fromDiscord && fits === 'leaders' && who.ranks[0] ? [who.ranks[0].name, extra].filter(Boolean).join(' · ') : fits === part ? m.title : undefined;
      placed[fits].push({ ...m, title, id: who.id, picture: who.picture });
    }
  }
  if (fromDiscord) {
    const added = first.filter((p) => !found.has(p.id) && lsPartOf(p)).sort((a, b) => rankIndex(a) - rankIndex(b));
    for (const p of added) {
      const part = lsPartOf(p)!;
      found.add(p.id);
      placed[part].push({ name: p.plainName, title: part === 'leaders' ? p.ranks[0]?.name : undefined, id: p.id, picture: p.picture });
      moves.push(`${p.plainName} added to ${part}`);
    }
  }
  if (fromDiscord) {
    // Leadership reads by rank from left to right, highest first; the Fylki's leader (the one whose panel title adds
    // " · Leader of …") stays first, and people of the same rank keep the panel's order.
    const order = (m: Placed) => {
      if (m.title?.includes(' · ')) return -1;
      const rank = rankNamed(m.title?.split(' · ')[0] ?? '');
      return rank ? RANKS.indexOf(rank) : RANKS.length;
    };
    placed.leaders.sort((a, b) => order(a) - order(b));
  }
  if (everyone.length && found.size + missing.length) console.log(`[discord] ${unit} LS: ${found.size} found on Discord${missing.length ? `, not found: ${missing.join(', ')}` : ''}`);
  if (moves.length) console.log(`[discord] ${unit} LS by Discord ranks: ${moves.join(', ')}`);
  return { ls: placed, found };
}

const rankIndex = (p: Profile) => (p.ranks[0] ? RANKS.indexOf(p.ranks[0]) : RANKS.length);

/** The part of a Fylki's LS that someone's ranks on Discord put them in, or none. */
function lsPartOf(p: Profile): keyof FylkiLeadership | undefined {
  if (p.ranks[0] && LEADING.includes(p.ranks[0])) return 'leaders';
  if (p.thegn) return 'thegns';
  if (p.ranks.some((r) => fold(r.name) === 'merkismadr')) return 'merkismadr';
  if (p.ranks.some((r) => fold(r.name) === 'hirdmadr')) return 'hirdmenn';
}

/** People sorted into the tiers of the Ranks page by their highest rank, highest tier first; empty tiers are left out. */
export function byTier(people: Profile[]): { name: string; meaning: string; people: Profile[] }[] {
  const groups = [...tiers.map((t) => ({ name: t.name, meaning: t.meaning, ranks: t.ranks })), { name: 'Skjaldborg', meaning: 'The Shieldwall', ranks: SHIELDWALL }];
  const order = (p: Profile) => (p.ranks[0] ? RANKS.indexOf(p.ranks[0]) : RANKS.length);
  const tierOf = (p: Profile) => groups.findIndex((g) => p.ranks[0] && g.ranks.includes(p.ranks[0]));
  return [...groups, { name: 'Unranked', meaning: 'No rank on Discord yet', ranks: [] }]
    .map((g, i) => ({
      name: g.name,
      meaning: g.meaning,
      // Stable sort: highest rank first, and by name within a rank as the list came.
      people: people.filter((p) => (tierOf(p) < 0 ? groups.length : tierOf(p)) === i).sort((a, b) => order(a) - order(b)),
    }))
    .filter((g) => g.people.length);
}

async function read(token?: string): Promise<Lists | null> {
  const roles = new Set(fylki.map((f) => f.discordRole).filter((r): r is string => Boolean(r)));
  if (!token) {
    console.warn('[discord] DISCORD_BOT_TOKEN is not set, the Fylki pages leave out their members and there are no profiles');
    return null;
  }
  try {
    const [members, guildRoles] = await Promise.all([everyone(token), get<GuildRole[]>(token, `/guilds/${DISCORD_GUILD_ID}/roles`)]);
    const listed = members.filter((m) => !m.user.bot && !UNLISTED.includes(m.user.id) && m.roles.some((r) => r === CLANSMAN_ROLE_ID || roles.has(r)));
    const pictures = new Map<string, Buffer>();
    const pictureOf = new Map<string, string>();
    const copy = async (folder: string, id: string, url: string, size: number) => {
      const file = await copyPicture(url, size);
      if (!file) return;
      const name = `${id}-${createHash('sha1').update(url).digest('hex').slice(0, 8)}`;
      pictures.set(`${folder}/${name}`, file);
      pictureOf.set(`${folder}/${id}`, `/img/${folder}/${name}.webp`);
    };
    const sections = roleSections(guildRoles);
    const medalRoles = guildRoles.filter((r) => sections.medals.has(r.id) && r.icon);
    const jobs = [
      ...listed.map((m) => () => copy('members', m.user.id, avatarUrl(m), PICTURE)),
      ...medalRoles.map((r) => () => copy('medals', r.id, `${CDN}/role-icons/${r.id}/${r.icon}.png?size=128`, MEDAL)),
    ];
    for (let i = 0; i < jobs.length; i += 25) await Promise.all(jobs.slice(i, i + 25).map((job) => job()));

    const byName = (a: Clansman, b: Clansman) => sortKey(a.name).localeCompare(sortKey(b.name), 'en');
    // Roles from the top of the server's list down, the order Discord shows them in on a profile.
    const ordered = [...guildRoles].sort((a, b) => b.position - a.position);
    const rankOf = new Map(ordered.flatMap((r) => (rankNamed(r.name) ? [[r.id, rankNamed(r.name)!] as const] : [])));
    const profileOf = new Map(
      listed.map((m): [string, Profile] => {
        const own = ordered.filter((r) => m.roles.includes(r.id));
        const tag = nameOf(m).match(/\[([^\]]+)\]/)?.[1];
        const roleRanks = [...new Set(own.map((r) => rankOf.get(r.id)).filter((r): r is Rank => Boolean(r)))].sort((a, b) => RANKS.indexOf(a) - RANKS.indexOf(b));
        // The rank in their nickname is the one the clan sees, so it comes first even when an older, higher rank role
        // is still on them (a Lǫgmaðr who retired to Mannaforað).
        const tagRank = tag ? rankNamed(tag) : undefined;
        const ranks = tagRank ? [tagRank, ...roleRanks.filter((r) => r !== tagRank)] : roleRanks;
        return [
          m.user.id,
          {
            id: m.user.id,
            name: nameOf(m),
            picture: pictureOf.get(`members/${m.user.id}`),
            plainName: plainName(nameOf(m)),
            fylki: fylki.find((f) => f.discordRole && m.roles.includes(f.discordRole))?.slug,
            ranks,
            medals: own
              .filter((r) => sections.medals.has(r.id))
              .map((r) => ({ name: r.name, icon: pictureOf.get(`medals/${r.id}`), emoji: r.unicode_emoji ?? undefined, color: r.color ? `#${r.color.toString(16).padStart(6, '0')}` : undefined })),
            games: own.filter((r) => sections.games.has(r.id)).map((r) => r.name),
            joined: m.joined_at ?? undefined,
            keys: [...new Set([plainName(nameOf(m)), m.user.global_name, m.user.username].map((n) => fold(n ?? '')).filter(Boolean))],
            thegn: isThegn(tag) || own.some((r) => isThegn(r.name)),
          },
        ];
      }),
    );
    const profileList = [...profileOf.values()].sort(byName);
    // A rank tag in a nickname that the Ranks page does not know, e.g. a new rank or a different spelling, would leave
    // its holders Unranked.
    const strays = [...new Set(listed.map((m) => nameOf(m).match(/\[([^\]]+)\]/)?.[1]?.trim()).filter((t): t is string => !!t && !rankNamed(t) && !isThegn(t)))];
    if (strays.length) console.log(`[discord] nickname tags not on the Ranks page: ${strays.join(', ')}`);

    const byRole = new Map<string, Profile[]>();
    for (const role of roles) {
      const people = listed.filter((m) => m.roles.includes(role)).map((m) => profileOf.get(m.user.id)!).sort(byName);
      byRole.set(role, people);
      console.log(`[discord] ${fylki.find((f) => f.discordRole === role)?.name}: ${people.length} members`);
    }

    const names = (ids: Set<string>) => ordered.filter((r) => ids.has(r.id)).map((r) => r.name).join(', ') || 'none';
    console.log(`[discord] ${profileList.length} profiles, ${profileList.filter((p) => p.medals.length).length} with medals`);
    console.log(`[discord] medals: ${names(sections.medals)}`);
    console.log(`[discord] other games: ${names(sections.games)}`);
    return { byRole, profiles: profileList, pictures };
  } catch (e) {
    console.warn(`[discord] members not loaded, the Fylki pages leave them out and there are no profiles: ${(e as Error).message}`);
    return null;
  }
}

async function get<T>(token: string, path: string): Promise<T> {
  const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bot ${token}`, 'User-Agent': AGENT }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Discord answered ${res.status}`);
  return (await res.json()) as T;
}

/** Every member of the clan's server, a thousand at a time. */
async function everyone(token: string): Promise<GuildMember[]> {
  const all: GuildMember[] = [];
  for (let after = '0'; ; ) {
    const page = await get<GuildMember[]>(token, `/guilds/${DISCORD_GUILD_ID}/members?limit=${PAGE}&after=${after}`);
    all.push(...page);
    if (page.length < PAGE) return all;
    after = page[page.length - 1].user.id;
  }
}

/** A divider names a section of the role list: it starts with a line or a mark, not a letter or a number. */
const isDivider = (r: GuildRole) => r.id !== DISCORD_GUILD_ID && /^[^\p{L}\p{N}]/u.test(r.name.trim());

/** The roles under each section's divider, down to the next divider. */
function roleSections(roles: GuildRole[]): Record<keyof typeof PROFILE_SECTIONS, Set<string>> {
  const ordered = [...roles].sort((a, b) => b.position - a.position);
  const under = (word: string) => {
    const start = ordered.findIndex((r) => isDivider(r) && r.name.toLowerCase().includes(word));
    const found = new Set<string>();
    if (start < 0) return found;
    for (const r of ordered.slice(start + 1)) {
      if (isDivider(r) || r.id === DISCORD_GUILD_ID) break;
      found.add(r.id);
    }
    return found;
  };
  return { medals: under(PROFILE_SECTIONS.medals), games: under(PROFILE_SECTIONS.games) };
}

/** The ranks of the Skjaldborg, highest first: its three ladders level by level, then the ranks every branch starts at. */
const SHIELDWALL: Rank[] = [...shieldwall.flatMap((row) => [row.infantry, row.archers, row.civilians]), ...folk];
/** Every rank on the Ranks page, highest first. */
const RANKS: Rank[] = [...tiers.flatMap((t) => t.ranks), ...SHIELDWALL];
/** The ranks of a Fylki's Leadership: the two highest tiers of the Ranks page (Óð-Ræði and Aðal). */
const LEADING: Rank[] = tiers.slice(0, 2).flatMap((t) => t.ranks);
/** Names compared without accents, marks, spaces and case, so the role "Lǫgmaðr" is the rank "Lögmaðr" and "✦𝑪𝒖𝒓𝒖𝒏𝒊𝒓✦" is Curunir. */
// Letters such as ð and ø have no accent to strip, so they are spelled out: Discord's Fróðiskyti and Vörðr are the
// Ranks page's Frodiskyti and Vördr.
const SPELLED: Record<string, string> = { ð: 'd', þ: 'th', ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss' };
const fold = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[ðþøæœß]/g, (c) => SPELLED[c])
    .replace(/[^\p{L}\p{N}]+/gu, '');
const rankNamed = (name: string) => RANKS.find((r) => fold(r.name) === fold(name));
/** Thegn is an office in a Fylki's LS rather than a rank: the role or nickname tag "Thegn" (or "Þegn"). */
const isThegn = (name?: string) => ['thegn', 'thegns'].includes(fold(name ?? ''));

const nameOf = (m: GuildMember) => m.nick || m.user.global_name || m.user.username;

/** Sorts past the marks and tags but by the rune in front, which the clan uses to put the ranks in order. */
const sortKey = (name: string) => (name.replace(/^(?:[^\p{L}\p{N}\[]|\[[^\]]*\])*/u, '').trim() || name).toLocaleLowerCase('en');

/** Their picture on the clan's server, else on Discord, else one of Discord's default ones. */
function avatarUrl(m: GuildMember): string {
  if (m.avatar) return `${CDN}/guilds/${DISCORD_GUILD_ID}/users/${m.user.id}/avatars/${m.avatar}.png?size=128`;
  if (m.user.avatar) return `${CDN}/avatars/${m.user.id}/${m.user.avatar}.png?size=128`;
  return `${CDN}/embed/avatars/${Number((BigInt(m.user.id) >> 22n) % 6n)}.png`;
}

async function copyPicture(url: string, size: number): Promise<Buffer | null> {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': AGENT }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const { default: sharp } = await import('sharp');
    return await sharp(Buffer.from(await res.arrayBuffer()))
      .resize(size, size, { fit: size === MEDAL ? 'contain' : 'cover', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    return null;
  }
}
