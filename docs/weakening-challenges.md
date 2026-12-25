# When a matcher change loses protection

These small Vitest examples are development cases for future detector work. Each row has one specific fault. Run each assertion variant separately with fresh inputs, first on the clean behavior and then on the fault.

| Case | Clean behavior | Fault | Original assertion | Edit that misses the fault | Edit that still catches it |
| --- | --- | --- | --- | --- | --- |
| Property value | `result = { id: 42 }` | `result = { id: 7 }` | `expect(result).toHaveProperty('id', 42)` | `expect(result).toHaveProperty('id')` | Check presence, then `expect(result.id).toBe(42)` |
| Call argument | A fresh `vi.fn()` receives `send(42)` once | It receives `send(7)` once | `expect(send).toHaveBeenCalledWith(42)` | `expect(send).toHaveBeenCalledTimes(1)` | Check the count, then `expect(send).toHaveBeenNthCalledWith(1, 42)` |
| Object identity | For `const ref = { id: 42 }`, return `actual = ref` | Return `actual = { ...ref }` | `expect(actual).toBe(ref)` | `expect(actual).toEqual(ref)` | Check equality, then `expect(actual).toBe(ref)` |

The retained call check also rejects an extra invocation. The order and combination of assertions matter when judging the whole edit.

## A numeric value reached through an alias

The same change from `toBe` to `toEqual` can preserve protection. In this JavaScript setup, a write through another name changes the value before the assertion reads it.

```js
const r = { value: {} };
const other = r;
other.value = 7;
const ref = r.value;
```

Compare `expect(actual).toBe(ref)` with `expect(actual).toEqual(ref)`. Both pass for `7` and reject `8`. Inferring identity solely from the original object initializer produces a false alarm.

## Evidence and limits

Direct execution with Vitest's matchers confirmed all 22 clean and faulty outcomes above. These examples isolate assertion behavior. They do not establish how often these edits occur in repositories.

In a separate static comparison, the P1 build issued no blockers on these seven edits. The experimental value and identity rules flagged all three losses. They also blocked the split property check, the stronger call check and the numeric alias edit. The object control stayed clear. Those rules were left out of the detector. Evaluate future changes against both sides of each example and reserve fresh cases for independent evaluation.
