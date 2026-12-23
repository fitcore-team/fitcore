# 02. Логика единой базы данных

## 1. Общие правила

1. **Каждая таблица** имеет служебные поля:
   - `id` — UUID (генерируется на устройстве → нет конфликтов при синхронизации);
   - `createdAt`, `updatedAt` — время UTC;
   - `deletedAt` — мягкое удаление (запись скрыта, но не стёрта);
   - `userId` — у всех пользовательских данных.
2. **Время:** `occurredAt` (точный момент UTC) + `localDate` (`ГГГГ-ММ-ДД`, день пользователя). Агрегация всегда по `localDate`.
3. **Единицы:** кг, см, граммы, ккал, секунды, метры.
4. **Версионирование:** профиль, цели и нормы не перезаписываются — создаётся новая версия с `effectiveFrom`. Текущая = последняя по дате.
5. **Снимки:** `MealItems` хранит рассчитанные КБЖУ на момент записи; `WorkoutSets` — фактические значения. Изменение справочника не меняет историю.
6. **Справочники двух видов:** глобальные (`ownerUserId = null`, поставляются с приложением) и личные (`ownerUserId = <пользователь>`).
7. **Производные таблицы** (`DailySummaries`, `PersonalRecords`, `Insights`) можно пересчитать из первичных.

## 2. ER-диаграмма

```mermaid
erDiagram
    Users ||--o{ UserProfiles : "версии профиля"
    Users ||--o{ Goals : "цели"
    Users ||--o{ NutritionTargets : "нормы"
    Users ||--o{ BodyMetrics : "замеры"
    Users ||--o{ DailyCheckins : "самочувствие"
    Users ||--o{ Meals : "приёмы пищи"
    Users ||--o{ WorkoutSessions : "тренировки"
    Users ||--o{ UserPrograms : "записи на программы"
    Users ||--o{ DailySummaries : "сводки"
    Users ||--o{ Insights : "инсайты"
    Users ||--o{ ActivityLog : "журнал"

    Goals ||--o{ NutritionTargets : "основание"

    Foods ||--o{ FoodPortions : "порции"
    Foods ||--o{ RecipeIngredients : ""
    Recipes ||--o{ RecipeIngredients : "состав"
    Meals ||--o{ MealItems : "состав"
    Foods ||--o{ MealItems : ""
    Recipes ||--o{ MealItems : ""

    Programs ||--o{ ProgramDays : "дни"
    ProgramDays ||--o{ ProgramExercises : "упражнения"
    Exercises ||--o{ ProgramExercises : ""
    ProgressionRules ||--o{ ProgramExercises : "прогрессия"
    Programs ||--o{ UserPrograms : ""

    UserPrograms ||--o{ WorkoutSessions : ""
    ProgramDays ||--o{ WorkoutSessions : "по плану"
    WorkoutSessions ||--o{ WorkoutExercises : ""
    Exercises ||--o{ WorkoutExercises : ""
    WorkoutExercises ||--o{ WorkoutSets : "подходы"
    WorkoutSets ||--o{ PersonalRecords : "рекорд"
    Exercises ||--o{ PersonalRecords : ""
```

## 3. Таблицы по модулям

### 3.1. Профиль

**Users** — учётная запись
| Поле | Тип | Описание |
|---|---|---|
| id | uuid | |
| displayName | string | имя или никнейм |
| email | string? | появится с сервером |
| locale | string | `ru` |
| unitSystem | enum | `metric` / `imperial` (только отображение) |
| timezone | string | для расчёта `localDate` |

**UserProfiles** — физические параметры (версионируемые)
| Поле | Тип | Описание |
|---|---|---|
| userId | uuid | |
| effectiveFrom | date | с какой даты действует версия |
| sex | enum | `male` / `female` (для формул) |
| birthDate | date | возраст вычисляется, не хранится |
| heightCm | number | |
| activityLevel | enum | `sedentary` / `light` / `moderate` / `active` / `very_active` |
| experienceLevel | enum | `none` / `beginner` / `intermediate` / `advanced` / `pro` |
| trainingDaysPerWeek | int | 1–7 |
| trainingLocation | enum | `gym` / `home` / `outdoor` |
| equipment | string[] | доступное оборудование |
| limitations | string? | травмы/ограничения (свободный текст, учитывается при подборе упражнений) |

> ⚠ Вес **не хранится** в профиле — берётся последний `BodyMetrics(type=weight)`.

**Goals** — цели (история)
| Поле | Тип | Описание |
|---|---|---|
| type | enum | `lose_fat` / `gain_muscle` / `strength` / `maintain` / `health` / `endurance` |
| targetWeightKg | number? | |
| weeklyRatePct | number? | желаемый темп (% массы в неделю), ограничен безопасными рамками |
| startedAt / endedAt | date | |
| status | enum | `active` / `completed` / `abandoned` |

**NutritionTargets** — нормы КБЖУ (история)
| Поле | Тип | Описание |
|---|---|---|
| effectiveFrom | date | |
| goalId | uuid | |
| kcal, proteinG, fatG, carbsG | number | базовая норма (день отдыха) |
| trainingDayKcalDelta | number | надбавка в тренировочный день |
| source | enum | `formula` / `adaptive` / `manual` |
| explanation | json | входные данные расчёта (BMR, коэффициент, TDEE) — для экрана «почему такая норма» |

### 3.2. Питание

**Foods** — продукты
| Поле | Тип | Описание |
|---|---|---|
| ownerUserId | uuid? | null = глобальный |
| name, brand | string | |
| barcode | string? | |
| kcal100, protein100, fat100, carbs100, fiber100 | number | на 100 г |
| source | enum | `seed` / `user` / `import` / `ai` |
| verified | bool | проверенный продукт |
| category | string? | категория справочника (крупы, мясо…), схема v2 |

**FoodPortions** — `foodId`, `name` («1 шт», «1 ст. л.»), `grams`.

**Recipes** — `ownerUserId`, `name`, `servings`, `totalWeightG`.
**RecipeIngredients** — `recipeId`, `foodId`, `grams`.

**Meals** — приём пищи
| Поле | Тип | Описание |
|---|---|---|
| localDate | date | |
| mealType | enum | `breakfast` / `lunch` / `dinner` / `snack` |
| occurredAt | datetime | |
| note | string? | |

**MealItems** — продукт в приёме пищи
| Поле | Тип | Описание |
|---|---|---|
| mealId | uuid | |
| foodId / recipeId | uuid | одно из двух |
| grams | number | |
| kcal, proteinG, fatG, carbsG | number | **снимок** на момент записи |
| nameSnapshot | string | название на момент записи |

**MealTemplates** (схема v2) — шаблон приёма пищи («мой обычный завтрак»): `userId`, `name`, `mealType?`, `items[]` — снимки продуктов (foodId/recipeId, граммы, КБЖУ).

> Миграции: схема v1 заморожена в `database.ts`; v2 добавила `foods.category` и таблицу `mealTemplates`. Реестр `tables.ts` всегда описывает последнюю версию, тест проверяет их совпадение.

### 3.3. Тренировки

**Exercises** — каталог упражнений
| Поле | Тип | Описание |
|---|---|---|
| ownerUserId | uuid? | null = глобальное |
| name | string | |
| primaryMuscle | enum | грудь, спина, плечи, бицепс, трицепс, квадрицепс, бицепс бедра, ягодицы, икры, пресс, … |
| secondaryMuscles | enum[] | |
| equipment | enum | штанга, гантели, тренажёр, блок, гиря, свой вес, резина |
| mechanic | enum | `compound` / `isolation` |
| movementPattern | enum | присед, тяга (наклон), жим горизонт., жим вертик., тяга горизонт., тяга вертик., выпад, кор |
| trackingType | enum | `weight_reps` / `reps` / `time` / `distance_time` |
| difficulty | enum | для фильтра по уровню |
| instructions | text | техника, частые ошибки |
| alternatives | uuid[] | для замены в тренировке |

**Programs** — программа (шаблон)
| Поле | Тип | Описание |
|---|---|---|
| ownerUserId | uuid? | null = из библиотеки |
| name, description | string | |
| level | enum | `beginner` / `intermediate` / `advanced` / `pro` |
| goal | enum | сила / масса / похудение / общая форма |
| splitType | enum | `full_body` / `upper_lower` / `ppl` / `bro_split` / `custom` |
| daysPerWeek | int | |
| durationWeeks | int? | null = бесконечный цикл |
| location | enum | зал / дом |
| basedOnProgramId | uuid? | если скопирована из библиотеки |

**ProgramDays** — `programId`, `weekIndex` (null = одинаково каждую неделю), `dayIndex`, `name` («День А — Верх»).

**ProgramExercises** — предписание
| Поле | Тип | Описание |
|---|---|---|
| programDayId, exerciseId | uuid | |
| order | int | порядок; `supersetGroup` для суперсетов |
| sets | int | |
| repsMin, repsMax | int | диапазон |
| intensityType | enum | `weight` / `percent_1rm` / `rpe` / `rir` |
| intensityValue | number? | |
| restSec | int | |
| progressionRuleId | uuid? | |

**ProgressionRules** — правило прогрессии
| type | Параметры (json) | Логика |
|---|---|---|
| `linear` | `{ stepKg: 2.5, failLimit: 2, deloadPct: 10 }` | каждая успешная тренировка +шаг; 2 провала → −10% |
| `double` | `{ stepKg: 2.5 }` | дошёл до верха диапазона во всех подходах → +вес, сброс к низу |
| `percent_wave` | `{ weeks: [[70,5],[75,5],[80,3]...] }` | % от 1ПМ по неделям |
| `rpe` | `{ targetRpe: 8, adjustPctPerRpe: 3 }` | вес подбирается по прошлому RPE |

**UserPrograms** — запись пользователя на программу: `programId`, `startedAt`, `endedAt`, `status` (`active`/`paused`/`completed`), `currentWeek`, `currentDayIndex`, `trainingMaxes` (json: рабочие максимумы для % программ).

**WorkoutSessions** — проведённая тренировка
| Поле | Тип | Описание |
|---|---|---|
| userProgramId, programDayId | uuid? | null = свободная тренировка |
| localDate | date | |
| startedAt, endedAt | datetime | |
| status | enum | `in_progress` / `completed` / `abandoned` |
| sessionRpe | int? | общая тяжесть 1–10 |
| note | string? | |

**WorkoutExercises** — `sessionId`, `exerciseId`, `order`, `programExerciseId?`, `note`.

**WorkoutSets** — подход
| Поле | Тип | Описание |
|---|---|---|
| workoutExerciseId | uuid | |
| setIndex | int | |
| setType | enum | `warmup` / `working` / `drop` / `failure` / `amrap` |
| weightKg, reps | number | |
| rpe / rir | number? | |
| durationSec, distanceM | number? | для кардио/статики |
| completed | bool | |

**PersonalRecords** (производная) — `exerciseId`, `recordType` (`e1rm` / `max_weight` / `max_reps` / `max_volume_session`), `value`, `achievedAt`, `workoutSetId`.

### 3.4. Прогресс и восстановление

**BodyMetrics** — замеры (расширяемо через `type`)
| Поле | Тип | Описание |
|---|---|---|
| type | enum | `weight` / `body_fat_pct` / `waist` / `chest` / `hips` / `arm` / `thigh` / `neck` / … |
| value | number | |
| localDate, occurredAt | | |
| source | enum | `manual` / `scale` / `import` |

**ProgressPhotos** (позже) — `localDate`, `pose`, `fileRef`.

**DailyCheckins** — `localDate`, `sleepHours`, `sleepQuality` 1–5, `energy` 1–5, `stress` 1–5, `soreness` 1–5, `steps?`, `note?`.

### 3.5. Аналитика

**DailySummaries** (производная, ключ `userId + localDate`) — см. раздел 6.3 концепции: факт и норма КБЖУ, тренировка (да/нет, объём, подходы, ср. RPE), вес и тренд, самочувствие, шаги, флаги полноты данных.

> `DailySummaries` пишет агрегатор аналитики напрямую (с проверкой схемы, без журнала изменений): таблица производная и пересчитывается из первичных данных — по событиям, при каждом анализе (последняя неделя) и после импорта.

**Insights**
| Поле | Тип | Описание |
|---|---|---|
| ruleId | string | какое правило сработало (`stall`, `low_protein`, …) |
| category | enum | `nutrition` / `training` / `progress` / `recovery` / `data_quality` |
| severity | enum | `info` / `suggestion` / `warning` |
| title, message | string | |
| explanation | json | цифры и логика вывода |
| dataRefs | json | ссылки на записи (тренировки, дни) |
| confidence | enum | `high` / `medium` / `low` |
| action | json? | предлагаемое изменение (тип + параметры) |
| status | enum | `new` / `seen` / `accepted` / `dismissed` / `expired` |
| feedback | string? | причина отклонения |

**ActivityLog** — журнал всех изменений: `entity`, `entityId`, `action` (`create`/`update`/`delete`), `diff` (json), `occurredAt`. Нужен для принципа «все действия сохраняются», отладки и будущей синхронизации.

### 3.6. Будущие таблицы (заложены в архитектуре)
`AIConversations`, `Reminders`, `Integrations` (Health Connect / Apple Health), `SyncState`, `Achievements`, `CoachClients` (режим тренера).

## 4. Индексы (для быстрой работы)
- `[userId+localDate]` — Meals, WorkoutSessions, BodyMetrics, DailyCheckins, DailySummaries
- `[userId+exerciseId+occurredAt]` — история упражнения (через WorkoutExercises)
- `[userId+type+localDate]` — BodyMetrics
- `[userId+effectiveFrom]` — UserProfiles, Goals, NutritionTargets
- `name`, `barcode` — Foods (поиск)
- `[userId+status]` — Insights

## 5. Пример: как один факт проходит через всю систему

Пользователь завершил тренировку ног в субботу:
1. **Тренировки** сохраняют `WorkoutSession` (+ упражнения и подходы), статус `completed`.
2. Событие `WorkoutCompleted` →
   - **Тренировки:** присед 100 × 5 → e1RM 116,7 кг > прошлого рекорда → `PersonalRecords` + событие `PRAchieved`; программа сдвигается на следующий день; для приседа по правилу `linear` следующий вес = 102,5 кг.
   - **Агрегатор:** `DailySummary(суббота)`: trained = true, volume = 8450, целевые ккал = базовые + надбавка.
   - **Питание** (через сводку): кольцо калорий на «Сегодня» показывает увеличенную норму.
   - **Аналитика:** правило «резкий рост нагрузки» — острая/хроническая = 1,1 → норма, инсайта нет; правило «прогрессия» → инсайт «Новый рекорд в приседе!».
   - **Журнал:** записи о создании сущностей.
3. В понедельник **недельный отчёт** учитывает эту тренировку в объёме, регулярности и силовой динамике.
