// What the plan's 15-minute check says about work that came to nothing (failed-turns.mjs), a message that went out late
// (outbox.mjs), what a scheduled routine found (routine-notice.mjs), and the end of a watch's permission (watch-messages.mjs).
export default {
  "Hilla's sign-in to its model no longer works": ["Hillas inloggning till sin modell inte längre fungerar", "Hillan kirjautuminen malliinsa ei enää toimi"],
  "it still went by the old sign-in to the model": ["den fortfarande gick efter den gamla inloggningen till modellen", "se käytti vielä vanhaa kirjautumista malliin"],
  "the model's account is out of credit or over its limit": ["modellens konto saknar pengar eller har nått sin gräns", "mallin tilillä ei ole saldoa tai sen raja on täynnä"],
  "the model's usage limit was reached": ["modellens användningsgräns är nådd", "mallin käyttöraja tuli täyteen"],
  "the model's service was overloaded": ["modellens tjänst var överbelastad", "mallin palvelu oli ylikuormittunut"],
  "the model's service had an error": ["modellens tjänst hade ett fel", "mallin palvelussa oli virhe"],
  "the model couldn't be reached": ["modellen inte gick att nå", "malliin ei saatu yhteyttä"],
  "it took too long": ["det tog för lång tid", "siinä kesti liian kauan"],
  "I can't answer here either until that is fixed.": ["Jag kan inte svara här heller förrän det är åtgärdat.", "En voi vastata täälläkään, ennen kuin se on korjattu."],
  "I can't answer here either until that is fixed. On the computer, run: {0}": [
    "Jag kan inte svara här heller förrän det är åtgärdat. Kör detta på datorn: {0}",
    "En voi vastata täälläkään, ennen kuin se on korjattu. Aja tietokoneella: {0}",
  ],
  ", because {0}": [", eftersom {0}", ", koska {0}"],
  ", for an unknown reason": [", av okänd anledning", ", tuntemattomasta syystä"],
  ", for a technical reason ({0})": [", av en teknisk orsak ({0})", ", teknisestä syystä ({0})"],

  "Your weekly plan for {0} didn't come: the turn that makes it failed at {1}{2}. Nothing was planned or created.": [
    "Din veckoplan för {0} kom inte: körningen som gör den misslyckades {1}{2}. Inget planerades eller skapades.",
    "Viikkosuunnitelmasi ajalle {0} ei tullut: sen tekevä ajo epäonnistui {1}{2}. Mitään ei suunniteltu eikä luotu.",
  ],
  "Your weekly plan for {0} didn't come: the turn that makes it ended at {1} without one. Nothing was planned or created.": [
    "Din veckoplan för {0} kom inte: körningen som gör den slutade {1} utan någon plan. Inget planerades eller skapades.",
    "Viikkosuunnitelmasi ajalle {0} ei tullut: sen tekevä ajo päättyi {1} ilman suunnitelmaa. Mitään ei suunniteltu eikä luotu.",
  ],
  "Say “plan my next week” and I'll make it now.": ["Säg ”planera min nästa vecka” så gör jag den nu.", "Sano ”suunnittele ensi viikkoni”, niin teen sen nyt."],
  "After that, say “plan my next week” and I'll make it.": ["Säg sedan ”planera min nästa vecka” så gör jag den.", "Sano sen jälkeen ”suunnittele ensi viikkoni”, niin teen sen."],

  "morning brief": ["morgonöversikten", "aamukatsaus"],
  "midday check in": ["middagskollen", "päivän välikatsaus"],
  "workout window": ["träningskollen", "treenikatsaus"],
  "evening review": ["kvällsgenomgången", "iltakatsaus"],
  "weekly review": ["veckogenomgången", "viikkokatsaus"],
  "The {0} didn't happen: it failed at {1}{2}.": ["{0} blev inte av: den misslyckades {1}{2}.", "{0} jäi tekemättä: se epäonnistui {1}{2}."],
  "Ask for the {0} and I'll do it now.": ["Be om {0} så gör jag den nu.", "Pyydä {0}, niin teen sen nyt."],
  "After that, ask for the {0} and I'll do it.": ["Be sedan om {0} så gör jag den.", "Pyydä sen jälkeen {0}, niin teen sen."],
  "“{0}” was due at {1} and didn't come{2}. It isn't tried again.": [
    "”{0}” skulle ha kommit {1} men kom inte{2}. Det görs inget nytt försök.",
    "”{0}” oli määrä tulla {1}, mutta se ei tullut{2}. Sitä ei yritetä uudelleen.",
  ],
  "“{0}” didn't come: it failed at {1}{2}.": ["”{0}” kom inte: det misslyckades {1}{2}.", "”{0}” ei tullut: se epäonnistui {1}{2}."],

  "Sent late: this was ready at {0}.": ["Skickat sent: det här var klart {0}.", "Lähetetty myöhässä: tämä oli valmis {0}."],

  "What changed: {0}": ["Det här har hänt: {0}", "Mitä on tapahtunut: {0}"],
  "Why it matters: {0}": ["Varför det spelar roll: {0}", "Miksi sillä on väliä: {0}"],
  "Decision needed: {0}": ["Att bestämma: {0}", "Päätettävää: {0}"],
  "Deadline: {0}": ["Senast: {0}", "Määräaika: {0}"],
  "Deadline: {0} (passed)": ["Senast: {0} (har passerat)", "Määräaika: {0} (mennyt)"],
  "Deadline: not known, so check it": ["Senast: okänt, så kontrollera det", "Määräaika: ei tiedossa, joten tarkista se"],
  "Deadline: “{0}” as it was written, so check the date": ["Senast: ”{0}” enligt källan, så kontrollera datumet", "Määräaika: lähteen mukaan ”{0}”, joten tarkista päivä"],
  "Source: {0}": ["Källa: {0}", "Lähde: {0}"],
  "Source: not given, so check it first": ["Källa: inte angiven, så kontrollera uppgiften först", "Lähde: ei ilmoitettu, joten tarkista tieto ensin"],
  "Also:": ["Dessutom:", "Lisäksi:"],

  "Stock alerts have stopped": ["Aktieaviseringarna har upphört", "Osakeilmoitukset ovat päättyneet"],
  "Stock alerts end soon": ["Aktieaviseringarna upphör snart", "Osakeilmoitukset päättyvät pian"],
  "I no longer check your stocks for news": ["jag söker inte längre efter nyheter om dina aktier", "en enää hae uutisia osakkeistasi"],
  "After that I won't check your stocks for news.": ["Därefter söker jag inte efter nyheter om dina aktier.", "Sen jälkeen en hae uutisia osakkeistasi."],
  "Your permission for them ends on {0}.": ["Ditt tillstånd för dem går ut den {0}.", "Lupasi niihin päättyy {0}."],
  "Your permission for them ended on {0}, so {1}.": ["Ditt tillstånd för dem gick ut den {0}, så {1}.", "Lupasi niihin päättyi {0}, joten {1}."],
  "I can't read the date your permission for them ends on, so {0}.": [
    "Jag kan inte läsa vilket datum ditt tillstånd för dem går ut, så {0}.",
    "En pysty lukemaan, minä päivänä lupasi niihin päättyy, joten {0}.",
  ],
  "To go on, they need a new date in Hilla's approval policy (config/approval-policy.json).": [
    "För att fortsätta behöver de ett nytt datum i Hillas godkännandepolicy (config/approval-policy.json).",
    "Jatkuakseen ne tarvitsevat uuden päivämäärän Hillan hyväksyntäkäytäntöön (config/approval-policy.json).",
  ],
};
