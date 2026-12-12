/* ColiGo — sélection de pays et de localités à l'échelle mondiale.
   Les villes sont saisies librement afin de couvrir aussi les localités non répertoriées. */
(function(){
  const CODES="AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(" ");
  const stored=(()=>{try{return JSON.parse(localStorage.getItem("coligo_location")||"{}")}catch{return {}}})();
  const region=(navigator.language||"fr-BF").split("-")[1]?.toUpperCase();
  const preferred=CODES.includes(stored.countryCode)?stored.countryCode:(CODES.includes(region)?region:"BF");
  const display=new Intl.DisplayNames([navigator.language||"fr"],{type:"region"});
  const countries=CODES.map(code=>({code,name:display.of(code)||code})).sort((a,b)=>a.name.localeCompare(b.name));
  function fill(select,selected){
    if(!select)return;
    select.innerHTML="";
    countries.forEach(c=>{const o=document.createElement("option");o.value=c.code;o.textContent=c.name+" ("+c.code+")";select.appendChild(o)});
    select.value=selected||preferred;
  }
  function save(country,city,language){
    const c=countries.find(x=>x.code===country)||countries.find(x=>x.code==="BF");
    const data={countryCode:c.code,countryName:c.name,city:(city||"").trim(),language:language||document.documentElement.lang||"fr"};
    localStorage.setItem("coligo_location",JSON.stringify(data));
    document.documentElement.lang=data.language;
    document.querySelectorAll("[data-coligo-location-label]").forEach(el=>el.textContent=data.city?data.city+", "+data.countryName:data.countryName);
    document.dispatchEvent(new CustomEvent("coligo:locationchange",{detail:data}));
    return data;
  }
  document.addEventListener("DOMContentLoaded",()=>{
    const country=document.querySelector("#coligo-country");
    const city=document.querySelector("#coligo-city");
    const language=document.querySelector("#coligo-language");
    if(country){
      fill(country,preferred);
      if(city)city.value=stored.city||"";
      if(language)language.value=stored.language||document.documentElement.lang||"fr";
      const apply=()=>save(country.value,city?.value,language?.value);
      country.addEventListener("change",apply);city?.addEventListener("change",apply);language?.addEventListener("change",apply);
      apply();
    }
    const home=document.querySelector("#coligo-global-location");
    if(home){
      const label=home.querySelector("[data-coligo-location-label]");
      if(label)label.textContent=stored.city?stored.city+", "+(stored.countryName||display.of(preferred)): (stored.countryName||display.of(preferred));
    }
  });
  window.ColiGoLocation={countries,preferredCountry:preferred,get:()=>({...stored}),save};
})();