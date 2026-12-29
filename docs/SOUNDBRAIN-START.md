# SoundBrain — הפעלה עצמאית

הפקודות עובדות רק אחרי שהקוד נמצא על המחשב והחבילה מותקנת. אם PowerShell פתוח על `C:\Users\shiba` ואין שם את התיקייה `soundbrain`, תופיע השגיאה `No module named soundbrain` ו-`requirements-soundbrain.txt` לא יימצא.

הקוד נמצא בענף `cursor/soundbrain-studio-engine-1c29`, לא בענף `main`.

## אם ההתקנה אומרת ש-`requirements-soundbrain.txt` חסר

הקובץ `SoundBrain.cmd` רץ מתיקייה שאין בה את הפרויקט. זה קורה כשמעתיקים רק את קובץ ההפעלה לשולחן העבודה, או כשמריצים אותו מחוץ לתיקיית הקוד. ההפעלה החדשה מחפשת את הפרויקט, ואם הוא חסר היא מורידה אותו אל `%USERPROFILE%\soundbrain-studio`.

## התקנה מכל תיקייה ב-Windows

הדבק את כל הבלוק ב-PowerShell, גם אם השורה הנוכחית היא `PS C:\Users\shiba>`:

```powershell
$Branch = "cursor/soundbrain-studio-engine-1c29"
$Dest = Join-Path $env:USERPROFILE "soundbrain-studio"
$Zip = Join-Path $env:TEMP "soundbrain-studio.zip"
Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/shibass792/claude-code-local/archive/refs/heads/$Branch.zip" -OutFile $Zip
$Extract = Join-Path $env:TEMP "soundbrain-studio-extract"
if (Test-Path $Extract) { Remove-Item -Recurse -Force $Extract }
Expand-Archive -Path $Zip -DestinationPath $Extract -Force
if (Test-Path $Dest) { Remove-Item -Recurse -Force $Dest }
Move-Item (Get-ChildItem $Extract | Select-Object -First 1).FullName $Dest
Set-Location $Dest
python -m pip install -r requirements-soundbrain.txt
python -m pip install -e .
python -m soundbrain init
python -m soundbrain doctor --lang he
python -m soundbrain serve --open
```

אם `python` לא מזוהה, התקן Python 3.10 ומעלה וסמן **Add python.exe to PATH**, ואז פתח חלון PowerShell חדש.

אחרי ההתקנה, מכל תיקייה:

```powershell
python -m soundbrain doctor --lang he
python -m soundbrain pipeline
python -m soundbrain serve --open
```

הפאנל נפתח בכתובת `http://127.0.0.1:8770/ui`. השאר את החלון פתוח בזמן השימוש.

אפשר גם ללחוץ פעמיים על `START-SOUNDBRAIN.cmd` בתיקיית הפרויקט. אם מעתיקים את הקובץ הזה למקום אחר, הוא עדיין מוצא את הפרויקט או מוריד אותו.

## בפאנל

הפאנל מחולק ללשוניות: מצב, ספרייה, חיפוש, התאמה, פרויקט, הרגלים ומוח.

1. בלשונית **מצב** אפשר לסרוק, לנתח, לקרוא פרויקטים, או להריץ הכל יחד. סריקה ראשונה של כמה כוננים יכולה לקחת זמן.
2. **ספרייה** מראה אילו כלים נמצאו, מה עדיין חסר, הספריות, והסאונדים שנותחו.
3. **חיפוש** מקבל שאלה בעברית או באנגלית, למשל `באס כמו Astrix`, ומראה איך השאלה הובנה.
4. **התאמה** בוחרת קיק מהספרייה או לפי שם, מסננת לפי תפקיד וסגנון, ומחפשת גם לפי סולם.
5. **פרויקט** בוחר פרויקט שכבר נקרא, מציג באסים, מלודיות וקיקים, ואת ה-DNA המלא.
6. **הרגלים** ו-**מוח** מציגים כלים, שרשראות, זוגות קיק-באס ונקודת התחלה.

`doctor` אומר מה חסר ומה הצעד הבא. אם כונן לא מחובר, הסריקה מדלגת עליו וכותבת זאת במפורש.

## מה נשאר על המחשב

- הקוד: `%USERPROFILE%\soundbrain-studio`
- ההגדרות: `%USERPROFILE%\.soundbrain\config.json`
- המאגר: `%USERPROFILE%\.soundbrain\soundbrain.db`
- הפאנל וה-API מאזינים רק ל-`127.0.0.1`

מחיקת התיקייה `.soundbrain` מוחקת את מה שהמנוע למד. קבצי האודיו עצמם לא משתנים.
