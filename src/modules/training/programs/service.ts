/**
 * Программы тренировок: библиотека, свои программы (конструктор), запись на программу,
 * тренировка по плану с рекомендуемыми весами, автоматическое продвижение по неделям.
 * Часть модуля «Тренировки» (владелец programs, programDays, programExercises, progressionRules, userPrograms).
 */
import type { EventBus } from '@/core/events/bus';
import { atomic } from '@/core/db/atomic';
import type { FitDB } from '@/core/db/database';
import type { Repositories } from '@/core/db/repository';
import type { Exercise, Program, ProgramDay, ProgramExercise, UserProgram } from '@/core/db/schemas';
import { estimate1RM, isWorkingSet } from '@/core/calc/strength';
import { formatNumber } from '@/core/calc/units';
import type { LocalDate } from '@/core/time/dates';
import type { TrainingService } from '../service';
import { RULE_PRESETS, type RuleKey } from './library';
import { suggest, type Rule, type Suggestion } from './progression';
import { intensityFor, ruleId, ruleKeysById } from './seed';
import { validateProgram, type ValidationResult } from './validate';

export class ProgramError extends Error {}

export interface ProgramProfile {
  age: number;
  experienceLevel: string;
  trainingDaysPerWeek: number;
  trainingLocation: string;
  goalType: string;
}

export interface ProgramDeps {
  today(userId: string): Promise<LocalDate>;
  profile(userId: string): Promise<ProgramProfile | null>;
}

export interface ProgramExerciseView {
  pe: ProgramExercise;
  exercise: Exercise;
  ruleKey: RuleKey;
}

export interface ProgramDayView {
  day: ProgramDay;
  exercises: ProgramExerciseView[];
}

export interface ProgramView {
  program: Program;
  days: ProgramDayView[];
  own: boolean;
  /** Упражнения, для которых нужен тренировочный максимум (процентные правила). */
  maxLifts: Exercise[];
  validation: ValidationResult;
}

export interface ActiveProgram {
  userProgram: UserProgram;
  program: Program;
  nextDay: ProgramDay;
  /** Неделя программы с 1. */
  week: number;
  sessionsDone: number;
}

export interface DraftExercise {
  exerciseId: string;
  sets: number;
  repsMin: number;
  repsMax: number;
  restSec: number;
  ruleKey: RuleKey;
  rpe: number | null;
}

export interface ProgramDraft {
  name: string;
  description: string;
  level: Program['level'];
  goal: Program['goal'];
  location: Program['location'];
  daysPerWeek: number;
  durationWeeks: number | null;
  days: { name: string; exercises: DraftExercise[] }[];
}

const LEVEL_OF_EXPERIENCE: Record<string, Program['level'][]> = {
  none: ['beginner'],
  beginner: ['beginner'],
  intermediate: ['intermediate', 'beginner'],
  advanced: ['advanced', 'intermediate'],
  pro: ['pro', 'advanced'],
};
const GOALS_OF: Record<string, Program['goal'][]> = {
  lose_fat: ['fat_loss', 'general'],
  gain_muscle: ['hypertrophy'],
  strength: ['strength', 'powerlifting'],
  maintain: ['general', 'hypertrophy'],
  health: ['general'],
  endurance: ['general', 'fat_loss'],
};

export class ProgramService {
  constructor(
    private db: FitDB,
    private repos: Repositories,
    private bus: EventBus,
    private training: TrainingService,
    private deps: ProgramDeps,
  ) {}

  // ───────────────────────── Чтение ─────────────────────────

  private visible(p: Program, userId: string) {
    return !p.deletedAt && (p.ownerUserId === null || p.ownerUserId === userId);
  }

  async list(userId: string): Promise<Program[]> {
    const order = { beginner: 0, intermediate: 1, advanced: 2, pro: 3 };
    return (await this.db.programs.filter((p) => this.visible(p, userId)).toArray()).sort(
      (a, b) => Number(Boolean(b.ownerUserId)) - Number(Boolean(a.ownerUserId)) || order[a.level] - order[b.level] || a.name.localeCompare(b.name, 'ru'),
    );
  }

  async get(userId: string, programId: string): Promise<ProgramView> {
    const program = await this.db.programs.get(programId);
    if (!program || !this.visible(program, userId)) throw new ProgramError('Программа не найдена');
    const days = (await this.repos.programDays.where('programId', programId)).sort((a, b) => a.dayIndex - b.dayIndex);
    const keys = await ruleKeysById();
    const dayViews: ProgramDayView[] = [];
    for (const day of days) {
      const pes = (await this.repos.programExercises.where('programDayId', day.id)).sort((a, b) => a.order - b.order);
      const exercises = await this.db.exercises.bulkGet(pes.map((p) => p.exerciseId));
      dayViews.push({
        day,
        exercises: pes
          .map((pe, i) => ({ pe, exercise: exercises[i]!, ruleKey: (pe.progressionRuleId && keys.get(pe.progressionRuleId)) || 'dbl' }))
          .filter((x) => Boolean(x.exercise)),
      });
    }
    const maxLiftMap = new Map<string, Exercise>();
    for (const d of dayViews) for (const e of d.exercises) if (RULE_PRESETS[e.ruleKey].type === 'percent_wave') maxLiftMap.set(e.exercise.id, e.exercise);
    return {
      program,
      days: dayViews,
      own: program.ownerUserId === userId,
      maxLifts: [...maxLiftMap.values()],
      validation: validateProgram({
        name: program.name,
        daysPerWeek: program.daysPerWeek,
        days: dayViews.map((d) => ({ name: d.day.name, exercises: d.exercises.map((e) => ({ ...e.exercise, ...e.pe })) })),
      }),
    };
  }

  /** Подбор программ под профиль: уровень, цель, место, число тренировок. */
  async recommend(userId: string, limit = 3): Promise<Program[]> {
    const profile = await this.deps.profile(userId);
    const all = (await this.list(userId)).filter((p) => !p.ownerUserId);
    if (!profile) return all.slice(0, limit);
    const levels = LEVEL_OF_EXPERIENCE[profile.experienceLevel] ?? ['beginner'];
    const goals = GOALS_OF[profile.goalType] ?? ['general'];
    const allowed = all.filter((p) => !(profile.age < 18 && (p.level === 'advanced' || p.level === 'pro')));
    const score = (p: Program) => {
      let s = 0;
      const li = levels.indexOf(p.level);
      s += li === 0 ? 50 : li > 0 ? 25 : -40;
      const gi = goals.indexOf(p.goal);
      s += gi === 0 ? 30 : gi > 0 ? 15 : 0;
      s += p.location === profile.trainingLocation ? 25 : profile.trainingLocation === 'gym' ? -10 : -60;
      s -= Math.abs(p.daysPerWeek - (profile.trainingDaysPerWeek || 3)) * 8;
      return s;
    };
    return allowed.sort((a, b) => score(b) - score(a)).slice(0, limit);
  }

  // ───────────────────────── Запись на программу ─────────────────────────

  private async estimateMax(userId: string, exerciseId: string): Promise<number | null> {
    const history = await this.training.recentWorkingSets(userId, exerciseId, 10);
    const best = Math.max(0, ...history.flat().map((s) => estimate1RM(s.weightKg ?? 0, s.reps ?? 0) ?? 0));
    return best > 0 ? Math.round(best * 0.9 * 2) / 2 : null;
  }

  /** Тренировочные максимумы по умолчанию: 90% от расчётного 1ПМ по истории. */
  async suggestedMaxes(userId: string, programId: string): Promise<Record<string, number | null>> {
    const view = await this.get(userId, programId);
    const out: Record<string, number | null> = {};
    for (const e of view.maxLifts) out[e.id] = await this.estimateMax(userId, e.id);
    return out;
  }

  async enroll(userId: string, programId: string, trainingMaxes: Record<string, number> = {}): Promise<UserProgram> {
    const view = await this.get(userId, programId);
    const profile = await this.deps.profile(userId);
    if (profile && profile.age < 18 && (view.program.level === 'advanced' || view.program.level === 'pro')) {
      throw new ProgramError('До 18 лет доступны программы уровней «Новичок» и «Средний»: организм растёт, работа с околопредельными весами преждевременна.');
    }
    const maxes: Record<string, number> = {};
    const missing: string[] = [];
    for (const e of view.maxLifts) {
      const v = trainingMaxes[e.id] ?? (await this.estimateMax(userId, e.id));
      if (v && v > 0 && v <= 500) maxes[e.id] = v;
      else missing.push(e.name);
    }
    if (missing.length) throw new ProgramError(`Укажите тренировочный максимум: ${missing.join(', ')}.`);

    const today = await this.deps.today(userId);
    const up = await atomic(this.db, this.bus, async () => {
      for (const cur of await this.repos.userPrograms.where('[userId+status]', [userId, 'active'])) {
        await this.repos.userPrograms.update(cur.id, { status: 'abandoned', endedAt: today });
      }
      return this.repos.userPrograms.create({
        userId,
        programId,
        startedAt: today,
        endedAt: null,
        status: 'active',
        currentWeek: 0,
        currentDayIndex: 0,
        trainingMaxes: maxes,
      });
    });
    await this.bus.publish('ProgramEnrolled', { userProgramId: up.id, programId }, { userId });
    return up;
  }

  async updateTrainingMaxes(userId: string, userProgramId: string, maxes: Record<string, number>): Promise<void> {
    const up = await this.repos.userPrograms.get(userProgramId);
    if (!up || up.userId !== userId) throw new ProgramError('Программа не найдена');
    for (const v of Object.values(maxes)) if (!(v > 0 && v <= 500)) throw new ProgramError('Максимум — от 1 до 500 кг');
    await this.repos.userPrograms.update(userProgramId, { trainingMaxes: { ...up.trainingMaxes, ...maxes } });
  }

  async stop(userId: string): Promise<void> {
    const today = await this.deps.today(userId);
    for (const cur of await this.repos.userPrograms.where('[userId+status]', [userId, 'active'])) {
      await this.repos.userPrograms.update(cur.id, { status: 'abandoned', endedAt: today });
    }
  }

  async active(userId: string): Promise<ActiveProgram | null> {
    const up = (await this.repos.userPrograms.where('[userId+status]', [userId, 'active']))[0];
    if (!up) return null;
    const program = await this.db.programs.get(up.programId);
    if (!program) return null;
    const days = (await this.repos.programDays.where('programId', program.id)).sort((a, b) => a.dayIndex - b.dayIndex);
    const nextDay = days[up.currentDayIndex % Math.max(1, days.length)];
    if (!nextDay) return null;
    const sessionsDone = await this.sessionsDone(up.id);
    return { userProgram: up, program, nextDay, week: up.currentWeek + 1, sessionsDone };
  }

  private async sessionsDone(userProgramId: string): Promise<number> {
    return (await this.repos.workoutSessions.where('userProgramId', userProgramId)).filter((s) => s.status === 'completed').length;
  }

  /**
   * Продвижение по программе считается из числа завершённых тренировок (а не прибавляется),
   * поэтому удаление тренировки или повторное событие не сбивают счёт.
   */
  async syncProgress(userProgramId: string): Promise<void> {
    const up = await this.repos.userPrograms.get(userProgramId);
    if (!up || up.status === 'abandoned') return;
    const program = await this.db.programs.get(up.programId);
    if (!program) return;
    const days = await this.repos.programDays.where('programId', program.id);
    const done = await this.sessionsDone(up.id);
    const currentDayIndex = done % Math.max(1, days.length);
    const currentWeek = Math.floor(done / program.daysPerWeek);
    const finished = program.durationWeeks !== null && currentWeek >= program.durationWeeks;
    const today = await this.deps.today(up.userId);
    await this.repos.userPrograms.update(up.id, {
      currentDayIndex,
      currentWeek: finished ? program.durationWeeks! - 1 : currentWeek,
      status: finished ? 'completed' : 'active',
      endedAt: finished ? today : null,
    });
  }

  // ───────────────────────── Тренировка по программе ─────────────────────────

  /** Рекомендации на следующий день программы (без записи). */
  async planForDay(userId: string, active: ActiveProgram, day: ProgramDay = active.nextDay): Promise<{ view: ProgramExerciseView; suggestion: Suggestion }[]> {
    const program = await this.get(userId, active.program.id);
    const dayView = program.days.find((d) => d.day.id === day.id);
    if (!dayView) throw new ProgramError('День программы не найден');
    const out = [];
    for (const v of dayView.exercises) {
      const rule = await this.ruleOf(v.pe);
      const history = (await this.training.recentWorkingSets(userId, v.exercise.id)).map((sets) => sets.map((s) => ({ weightKg: s.weightKg, reps: s.reps, rpe: s.rpe })));
      out.push({
        view: v,
        suggestion: suggest({
          rule,
          prescription: v.pe,
          history,
          trackingType: v.exercise.trackingType,
          equipment: v.exercise.equipment,
          week: active.week,
          trainingMaxKg: active.userProgram.trainingMaxes[v.exercise.id] ?? null,
        }),
      });
    }
    return out;
  }

  private async ruleOf(pe: ProgramExercise): Promise<Rule> {
    const row = pe.progressionRuleId ? await this.db.progressionRules.get(pe.progressionRuleId) : undefined;
    return row ? { type: row.type, params: row.params } : { type: 'double', params: {} };
  }

  /** Начать тренировку по программе: упражнения и подходы заполнены рекомендуемыми весами. */
  async startWorkout(userId: string) {
    const existing = await this.training.active(userId);
    if (existing) return existing;
    const active = await this.active(userId);
    if (!active) throw new ProgramError('Нет активной программы');
    const plan = await this.planForDay(userId, active);
    return this.training.start(userId, {
      userProgramId: active.userProgram.id,
      programDayId: active.nextDay.id,
      prepare: async (sessionId) => {
        for (const [order, { view, suggestion: s }] of plan.entries()) {
          const range = view.pe.repsMin === view.pe.repsMax ? `${view.pe.repsMin}` : `${view.pe.repsMin}–${view.pe.repsMax}`;
          const time = view.exercise.trackingType === 'time';
          const unit = time ? ' сек' : '';
          const rpe = view.pe.intensityType === 'rpe' && view.pe.intensityValue ? ` @ RPE ${formatNumber(view.pe.intensityValue, 1)}` : '';
          const we = await this.repos.workoutExercises.create({
            sessionId,
            exerciseId: view.exercise.id,
            programExerciseId: view.pe.id,
            order,
            note: `План: ${view.pe.sets}×${range}${unit}${rpe} · отдых ${formatNumber(view.pe.restSec / 60, 1)} мин. ${s.note}`.slice(0, 500),
          });
          for (let setIndex = 0; setIndex < s.sets; setIndex++) {
            await this.repos.workoutSets.create({
              workoutExerciseId: we.id,
              setIndex,
              setType: 'working',
              weightKg: s.weightKg,
              reps: time ? null : s.reps,
              rpe: null,
              rir: null,
              durationSec: time ? s.reps : null,
              distanceM: null,
              completed: false,
            });
          }
        }
      },
    });
  }

  // ───────────────────────── Конструктор ─────────────────────────

  private async exerciseMeta(ids: string[]): Promise<Map<string, Exercise>> {
    const rows = await this.db.exercises.bulkGet([...new Set(ids)]);
    return new Map(rows.filter((e): e is Exercise => Boolean(e)).map((e) => [e.id, e]));
  }

  /** Превращает завершённую свободную тренировку в программу из одного дня. */
  async saveFromWorkout(userId: string, sessionId: string, name: string): Promise<Program> {
    const view = await this.training.getWorkout(userId, sessionId);
    if (view.session.status !== 'completed') throw new ProgramError('Сначала завершите тренировку');
    const exercises: DraftExercise[] = [];
    for (const b of view.blocks) {
      const working = b.sets.filter(isWorkingSet);
      if (!working.length) continue;
      const reps = working.map((s) => s.reps ?? 0).filter((r) => r > 0);
      const repsMin = reps.length ? Math.min(100, Math.min(...reps)) : 8;
      const top = reps.length ? Math.min(100, Math.max(...reps)) : 12;
      // диапазон нужен двойной прогрессии: при одинаковых повторах оставляем запас в 2 повтора
      exercises.push({ exerciseId: b.exercise.id, sets: Math.min(20, working.length), repsMin, repsMax: top > repsMin ? top : Math.min(100, repsMin + 2), restSec: 90, ruleKey: 'dbl', rpe: null });
    }
    if (!exercises.length) throw new ProgramError('В этой тренировке нет выполненных подходов');
    const profile = await this.deps.profile(userId);
    const { program } = await this.save(userId, {
      name,
      description: `Сохранено из тренировки ${view.session.localDate}`,
      level: LEVEL_OF_EXPERIENCE[profile?.experienceLevel ?? 'beginner']?.[0] ?? 'beginner',
      goal: 'general',
      location: (profile?.trainingLocation ?? 'gym') as Program['location'],
      daysPerWeek: 1,
      durationWeeks: null,
      days: [{ name: 'Тренировка', exercises }],
    });
    return program;
  }

  async validateDraft(draft: ProgramDraft): Promise<ValidationResult> {
    const meta = await this.exerciseMeta(draft.days.flatMap((d) => d.exercises.map((e) => e.exerciseId)));
    return validateProgram({
      name: draft.name,
      daysPerWeek: draft.daysPerWeek,
      days: draft.days.map((d) => ({
        name: d.name,
        exercises: d.exercises.filter((e) => meta.has(e.exerciseId)).map((e) => ({ ...meta.get(e.exerciseId)!, sets: e.sets, repsMin: e.repsMin, repsMax: e.repsMax })),
      })),
    });
  }

  async draftFrom(userId: string, programId: string): Promise<ProgramDraft> {
    const v = await this.get(userId, programId);
    return {
      name: v.program.name,
      description: v.program.description,
      level: v.program.level,
      goal: v.program.goal,
      location: v.program.location,
      daysPerWeek: v.program.daysPerWeek,
      durationWeeks: v.program.durationWeeks,
      days: v.days.map((d) => ({
        name: d.day.name,
        exercises: d.exercises.map((e) => ({
          exerciseId: e.exercise.id,
          sets: e.pe.sets,
          repsMin: e.pe.repsMin,
          repsMax: e.pe.repsMax,
          restSec: e.pe.restSec,
          ruleKey: e.ruleKey,
          rpe: e.pe.intensityType === 'rpe' ? e.pe.intensityValue : null,
        })),
      })),
    };
  }

  /** Сохранить свою программу (новую или изменить существующую). Ошибки проверки блокируют. */
  async save(userId: string, draft: ProgramDraft, programId?: string): Promise<{ program: Program; validation: ValidationResult }> {
    const validation = await this.validateDraft(draft);
    if (validation.errors.length) throw new ProgramError(validation.errors.join(' '));
    if (draft.durationWeeks !== null && !(Number.isInteger(draft.durationWeeks) && draft.durationWeeks >= 1 && draft.durationWeeks <= 52)) {
      throw new ProgramError('Длительность — от 1 до 52 недель или без ограничения.');
    }
    if (programId) {
      const cur = await this.repos.programs.get(programId);
      if (!cur || cur.ownerUserId !== userId) throw new ProgramError('Можно менять только свои программы');
    }
    const meta = await this.exerciseMeta(draft.days.flatMap((d) => d.exercises.map((e) => e.exerciseId)));
    // id правил считаются хэшем (crypto) — ДО транзакции: внутри неё любое не-Dexie ожидание закрывает транзакцию
    const usedKeys = [...new Set(draft.days.flatMap((d) => d.exercises.map((e) => e.ruleKey)))];
    const ruleIds = new Map(await Promise.all(usedKeys.map(async (k) => [k, await ruleId(k)] as const)));
    const program = await atomic(this.db, this.bus, async () => {
      const fields = {
        name: draft.name.trim(),
        description: draft.description.trim(),
        level: draft.level,
        goal: draft.goal,
        splitType: 'custom' as const,
        daysPerWeek: draft.daysPerWeek,
        durationWeeks: draft.durationWeeks,
        location: draft.location,
      };
      let p: Program;
      if (programId) {
        p = await this.repos.programs.update(programId, fields);
        for (const d of await this.repos.programDays.where('programId', programId)) {
          for (const e of await this.repos.programExercises.where('programDayId', d.id)) await this.repos.programExercises.softDelete(e.id);
          await this.repos.programDays.softDelete(d.id);
        }
      } else {
        p = await this.repos.programs.create({ ...fields, ownerUserId: userId, basedOnProgramId: null });
      }
      for (let i = 0; i < draft.days.length; i++) {
        const d = draft.days[i]!;
        const day = await this.repos.programDays.create({ programId: p.id, weekIndex: null, dayIndex: i, name: d.name.trim() || `День ${i + 1}` });
        for (let j = 0; j < d.exercises.length; j++) {
          const e = d.exercises[j]!;
          if (!meta.has(e.exerciseId)) continue;
          await this.repos.programExercises.create({
            programDayId: day.id,
            exerciseId: e.exerciseId,
            order: j,
            supersetGroup: null,
            sets: e.sets,
            repsMin: e.repsMin,
            repsMax: e.repsMax,
            ...intensityFor(e.ruleKey, e.ruleKey === 'rpe' || e.ruleKey === 'rpe_d' ? (e.rpe ?? 8) : undefined),
            restSec: e.restSec,
            progressionRuleId: ruleIds.get(e.ruleKey)!,
            notes: null,
          });
        }
      }
      return p;
    });
    // если по этой программе идёт запись — позиция могла сместиться (дней стало меньше)
    for (const up of await this.repos.userPrograms.where('programId', program.id)) if (up.status === 'active') await this.syncProgress(up.id);
    return { program, validation };
  }

  /** Копия программы (обычно из библиотеки) — чтобы изменить под себя. */
  async copy(userId: string, programId: string): Promise<Program> {
    const draft = await this.draftFrom(userId, programId);
    const { program } = await this.save(userId, { ...draft, name: `${draft.name} (моя)`.slice(0, 120) });
    await this.repos.programs.update(program.id, { basedOnProgramId: programId });
    return program;
  }

  async delete(userId: string, programId: string): Promise<void> {
    const p = await this.repos.programs.get(programId);
    if (!p || p.ownerUserId !== userId) throw new ProgramError('Можно удалять только свои программы');
    for (const up of await this.repos.userPrograms.where('programId', programId)) {
      if (up.status === 'active') await this.repos.userPrograms.update(up.id, { status: 'abandoned', endedAt: await this.deps.today(userId) });
    }
    await this.repos.programs.softDelete(programId);
  }
}

/** Подписки: завершили или удалили тренировку по программе → пересчитать позицию в программе. */
export function registerProgramSubscriptions(bus: EventBus, db: FitDB, service: ProgramService): () => void {
  const sync = async (sessionId: string) => {
    const s = await db.workoutSessions.get(sessionId);
    if (s?.userProgramId) await service.syncProgress(s.userProgramId);
  };
  const off1 = bus.on('WorkoutCompleted', (e) => sync(e.payload.sessionId));
  const off2 = bus.on('EntityDeleted', async (e) => {
    if (e.payload.entity === 'workoutSessions') await sync(e.payload.entityId);
  });
  return () => {
    off1();
    off2();
  };
}
