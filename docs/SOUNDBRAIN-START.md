# SoundBrain — הפעלה עצמאית

המנוע רץ על המחשב שלך. אחרי ההתקנה אין צורך בסוכן כדי לסרוק, לחפש, או לבדוק פרויקט.

## Windows

1. התקן Python 3.10 ומעלה, וסמן **Add python.exe to PATH**.
2. לחץ פעמיים על `launchers\SoundBrain.cmd`.
3. החלון יתקין את `numpy`, יזהה את הכוננים, ויפתח את הפאנל בכתובת `http://127.0.0.1:8770/ui`.
4. בפאנל לחץ **סרוק, נתח ולמד**. סריקה ראשונה של כמה כוננים יכולה לקחת זמן. אפשר להשאיר את החלון פתוח ולחזור אחר כך.
5. חפש בעברית או באנגלית, למשל `באס כמו Astrix` או `kick שמתאים ל-145 Full On`.
6. כדי לבדוק פרויקט, הדבק נתיב כמו `H:\Projects\Night Track.cpr`.

השאר את חלון ההפעלה פתוח כל עוד הפאנל בשימוש. סגירת החלון עוצרת את השרת המקומי.

## שורת פקודה

```bat
pip install -r requirements-soundbrain.txt
python -m soundbrain init
python -m soundbrain doctor --lang he
python -m soundbrain pipeline
python -m soundbrain serve --open
```

`doctor` אומר מה חסר ומה הצעד הבא. אם כונן לא מחובר, הסריקה מדלגת עליו וכותבת זאת במפורש.

## מה נשאר על המחשב

- ההגדרות: `%USERPROFILE%\.soundbrain\config.json`
- המאגר: `%USERPROFILE%\.soundbrain\soundbrain.db`
- הפאנל וה-API מאזינים רק ל-`127.0.0.1`

מחיקת התיקייה `.soundbrain` מוחקת את מה שהמנוע למד. קבצי האודיו עצמם לא משתנים.
