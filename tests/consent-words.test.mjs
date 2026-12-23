import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { asksForRoutine, asksToReplace, isPlainYes, isRequest, tellsRoutine } from "../scripts/lib/consent-words.mjs";

const allOf = (replies, test, expected) =>
  assert.deepEqual(replies.filter((reply) => test(reply) !== expected), [], `expected ${expected}`);

describe("requests in the user's own words", () => {
  it("reads a clear request in English, Swedish, Finnish, and a mix", () => {
    allOf(
      [
        "Yes, save it", "Remember this as my meeting prep routine", "Can you remember my bad-shot reset?", "Add one breath before the target step",
        "Remove visualization from my pre-round routine", "I'd like you to remember this as my pre-shot routine", "lock that in as my warm-up", "ok great, save that",
        "Ja, spara den", "Kan du spara det här som min rutin?", "lagg till ett andetag", "Ändra mitt nyckelord till lugn", "Ta bort visualiseringen", "Kom ihåg det här som min uppvärmning",
        "Tallenna tämä mun resetiksi", "Voitko tallentaa tämän?", "lisaa yksi hengitys", "Ota tää talteen", "Vaihda avainsana rauhaksi", "tallenna vaan",
        "Joo save it", "ja spara it please", "ok tallenna that",
      ],
      isRequest,
      true,
    );
  });

  it("reads everyday wordings, and a polite \"if you could\" sets no condition", () => {
    allOf(
      [
        "Right then, can you jot this down for me?", "I'd be really grateful if you could make a note of that routine", "um can we save this", "jot down my warm-up",
        "kan du peta in vattenflaskan i packlistan", "Jag vore tacksam om du antecknade min rutin", "asså skriv upp min uppvärmning", "rensa ut meditationen ur morgonrutinen", "för in det",
        "Voisitko ystävällisesti kirjata tämän?", "mie haluun et tallennat tän", "jemmaa tää", "iske muistiin mun resetti", "vaihetaan nimi sulkemisajaksi", "olisin kiitollinen jos voisit tallentaa tämän",
      ],
      isRequest,
      true,
    );
    allOf(
      ["save it if you could be bothered to ask first", "spara den om du tycker det", "tallenna jos se on hyvä", "I'd be grateful if you could not save that", "Jag vore tacksam om du inte sparade den", "en halua et tallennat sitä", "et tallenna sitä"],
      isRequest,
      false,
    );
  });

  it("never reads a refusal as one", () => {
    allOf(
      [
        "Please don't save that", "I'd rather you didn't save that", "Thanks, but there's no need to store it", "Don’t change anything", "yes but don't save the last step", "you can save your breath",
        "Spara inte det", "snälla spara inte den", "Nej, spara inte", "Det behöver du inte spara", "låt bli att spara",
        "Älä tallenna tätä", "Ei, älä tallenna", "En halua että tallennat", "ei tarvitse tallentaa", "turha tallentaa",
        "Yes mutta älä tallenna", "ja men don't save it", "nej tack, don't",
      ],
      isRequest,
      false,
    );
  });

  it("asks about conditions, doubts, questions, corrections, and what is said for later", () => {
    allOf(
      [
        "Yes if you must", "Yeah, save it when I've tried it twice", "Maybe save it later", "Should I save it?", "Save it? No.", "yes, but change the cue first", "Save the other one", "let me think about saving it",
        "Ja om du vill", "spara den om den funkar imorgon", "kanske spara den sen", "Ja men inte steg två", "ska jag spara den?",
        "Tallenna jos se toimii huomenna", "Joo mutta ei toista vaihetta", "tallenna, mut vaan arkipäiville", "pitäiskö se tallentaa?", "ehkä myöhemmin",
        "ok jos you want", "joo save it later",
      ],
      isRequest,
      false,
    );
  });

  it("asks when a request is taken back, meant the other way round, or someone else's", () => {
    allOf(
      [
        "Add it... or no, leave it", "delete it - wait no keep it", "ta bort den, eller nä behåll", "poista se, tai siis jätä", "delete it, not this one",
        "Oh great, save it so I can fail again", "sure, because that worked so well", "yeah right, save it", "radera hela mitt liv på samma gång", "juu, poista vaan kaikki samantien",
        "my coach said save it", "'Save it' he said", "my wife goes: nice one. just add it already", "min coach sa spara den", "valmentaja sanoi että tallenna se",
        "I keep changing it every week", "I saved it already", "Jag sparar den själv", "Tallensin sen jo", "Remember that round in June?", "Can you save playbooks?", "sure, save it under 'things that never happen' 😂 no thanks", "nästan rätt, byt plats på två och tre innan du sparar", "swap two and three before you save it",
      ],
      isRequest,
      false,
    );
  });

  it("leaves a \"don't\" or a \"stop\" inside the routine alone", () => {
    allOf(
      [
        "Save that as my reset: walk away, breathe, don't rush", "Save this as my reset:\nstop\nbreathe\ndon't change the grip", 'Add "don\'t look up" as the last step', "Set the cue to 'never up, never in'",
        "Spara: gå undan, andas, stressa inte", "Tallenna: kävele pois, hengitä, älä kiirehdi",
        "Save this as my reset: stop", "Save this as my reset: wait", "Save this as my tee cue: don't force it",
        // Quoted, it is a text to save and no answer.
        'Save my bad-shot reset with the cue "don\'t save it"', 'Save that reset, cue "if in doubt, exhale"', 'Spara rutinen med ordet "senare"', 'Tallenna rutiini sanalla "myöhemmin"',
      ],
      isRequest,
      true,
    );
    allOf(["Save that: don't save it", "Save that: no", "Spara den: nej", "Tallenna se: ei sittenkään", "Save this as my reset: walk away, breathe. No wait, don't save it.", "Spara: gå undan, andas. Nej, spara inte", "Tallenna tämä: hengitä, lyö. Eiku ei sittenkään"], isRequest, false);
  });

  it("counts a request only for the routine it is about", () => {
    const texts = ["Bad-shot reset", "Walk away from the shot", "Slow exhale", "Say: next shot"];
    const isAbout = (reply) => asksForRoutine(reply, texts);
    allOf(["Save it", "spara", "tallenna vaan", "ok great, save", "add a slow exhale first", "Change the last step", "Poista toinen vaihe"], isAbout, true);
    allOf(
      ["yes, add milk to the shopping list", "add a task to buy milk", "ok delete the older draft, not that task", "lägg till mjölk på inköpslistan", "lisää maito kauppalistaan", "yes change my dentist appointment"],
      isAbout,
      false,
    );
    // The verb of a request is no content, even when a step starts with it.
    assert.equal(asksForRoutine("Lägg till mjölk och ägg på inköpslistan", ["Kvällsrutin", "Lägg undan mobilen", "Läs tio sidor"]), false);
    assert.equal(asksForRoutine("Lisää maito kauppalistaan", ["Iltarutiini", "Lisää puita takkaan"]), false);
    assert.equal(asksForRoutine("Lägg till mobilen", ["Kvällsrutin", "Lägg undan mobilen", "Läs tio sidor"]), true);
  });

  it("needs an idiom or a loose verb to name the routine", () => {
    const texts = ["Bad-shot reset", "Walk away from the shot", "Slow exhale", "Say: next shot"];
    const isAbout = (reply) => asksForRoutine(reply, texts);
    allOf(["Move the last step first", "take the exhale out", "ditch the slow exhale", "tack on a walk away", "Laita hengitys pois rutiinista", "Remember that my reset starts with a slow exhale"], isAbout, true);
    allOf(
      ["cut it out", "take it easy", "put it this way", "take that back", "drop the ball", "bin it", "you can bank on it", "heitä se roskiin", "Remember that the range closes at eight", "kom ihåg att jag är borta på fredag", "muista että oon lomalla", "save some energy for the last holes", "lisää golfia!"],
      isAbout,
      false,
    );
  });

  it("finds the request before or after what is to be saved", () => {
    allOf(
      ["My reset: walk away, breathe, commit. Save that.", "Walk away\nbreathe\ncommit\nsave that as my reset", "Mun resetti: kävele pois, hengitä. Tallenna se.", "Change the wake-up step to 6:30", "Remove the last two steps", "Add a five second wait"],
      isRequest,
      true,
    );
    allOf(["My reset: walk away, breathe. Should I save that?", "Not sure about this: walk away, breathe. Save that.", "Save it at 22:30, no wait, don't"], isRequest, false);
  });

  it("asks to replace only when the words do", () => {
    allOf(["Replace it with this one", "Overwrite the old one", "Save this instead", "Ersätt den gamla med den här", "korvaa vanha tällä"], asksToReplace, true);
    allOf(["Save that as my reset", "Please don't replace it", "Ersätt inte den", "älä korvaa sitä", "Yes"], asksToReplace, false);
  });

  it("takes a routine told as it is only when the message tells it", () => {
    const steps = ["target", "breath", "commit"];
    assert.equal(tellsRoutine("My pre-round routine is target, breath, commit", steps), true);
    assert.equal(tellsRoutine("Min rutin är andas, sikta, slå", ["Andas", "Sikta", "Slå"]), true);
    assert.equal(tellsRoutine("Mun rutiini on hengitys, tähtäys, lyönti", ["Hengitys", "Tähtäys", "Lyönti"]), true);
    allOf(["My routine is a mess", "my pre-round routine is the best", "Is my routine target, breath, commit?", "My routine isn't target, breath, commit", "maybe my routine is target, breath, commit"], (reply) => tellsRoutine(reply, steps), false);
  });
});

describe("a plain yes", () => {
  it("is one when every part of the reply is", () => {
    allOf(["Yes", "yes please", "Go ahead", "ok 👍", "please do", "Sure, thanks", "yes please, thank you", "Ja", "ja tack", "ja gärna", "ok gor sa", "Joo", "kyllä kiitos", "jep tee se", "ok kör, do it", "yes kiitos"], isPlainYes, true);
    allOf(
      [
        "aye, crack on", "Go on then, that's great", "That would be lovely, thank you. Please proceed.", "yesss exactly that 🔥", "cool cool make it happen",
        "självklart, fixa det", "jo men det är klart", "precis så vill jag ha det, tack", "aa jättebra, in med den",
        "anna palaa vaan", "Se käy oikein hyvin, ole hyvä ja tee niin.", "hyvä on, lyö lukkoon", "tottakai, siitä vaan", "jep, confirmed, tack",
      ],
      isPlainYes,
      true,
    );
  });

  it("is not one with anything else in it, and never a request on its own", () => {
    allOf(
      ["", undefined, "Thanks", "perfect", "all good thanks", "fine, thanks", "det går bra tack", "ok thanks", "yes?", "ok…", "yes if you must", "ja ja", "joo joo", "yes no", "ja men inte nu", "joo ehkä", "yes to the first one", "ok 🙄", "not yes", "jo visst för det funkade ju", "jo visst", "yeah right", "yes 😏", "jaaa", "exactly the opposite", "precis tvärtom", "just joo", "go on then, but shorter", "hyvä on, mutta myöhemmin", "bet you won't", "klockrent, tack", "no", "nej", "ei"],
      isPlainYes,
      false,
    );
    allOf(["Yes", "ja", "joo", "ok", "Go ahead"], isRequest, false);
  });
});

it("reads the longest message it accepts without getting stuck", () => {
  for (const unit of ["save ", "don't ", "save it as my ", "spara inte ", "'", "yes ", "my routine ", "ei "]) {
    const started = performance.now();
    asksForRoutine(unit.repeat(2000).slice(0, 2000), ["Bad-shot reset"]);
    isPlainYes(unit.repeat(2000).slice(0, 2000));
    assert.ok(performance.now() - started < 2000, `slow on repeated ${JSON.stringify(unit)}`);
  }
});
