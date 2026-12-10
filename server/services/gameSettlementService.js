const supabase = require('./database');
const { sendBetWonSms } = require('./smsService.js');

async function sendWonSmsWithFallback({ userId, directPhone, betRef, amountWon }) {
  try {
    let smsPhone = directPhone || null;

    if (!smsPhone && userId) {
      const { data: userRow } = await supabase
        .from('users')
        .select('phone_number')
        .eq('id', userId)
        .maybeSingle();
      smsPhone = userRow?.phone_number || null;
    }

    if (!smsPhone && userId) {
      const { data: txWithPhone } = await supabase
        .from('transactions')
        .select('phone_number')
        .eq('user_id', userId)
        .not('phone_number', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      smsPhone = txWithPhone?.phone_number || null;
    }

    if (!smsPhone) {
      console.warn(`⚠️ Won SMS skipped: no phone number found for user ${userId || 'unknown'}`);
      return false;
    }

    const ok = await sendBetWonSms(smsPhone, betRef, Number(amountWon) || 0);
    if (!ok) {
      console.warn(`⚠️ Won SMS failed for ${smsPhone} bet ${betRef}`);
    }
    return ok;
  } catch (error) {
    console.warn('⚠️ Won SMS fallback error:', error.message);
    return false;
  }
}

function evaluateSelectionOutcome(selection, game) {
  const { market_key, market_type } = selection;
  const { home_score, away_score } = game;

  if (home_score === null || away_score === null) {
    return 'pending';
  }

  const totalGoals = home_score + away_score;
  const homeWin = home_score > away_score;
  const awayWin = away_score > home_score;
  const draw = home_score === away_score;
  const btts = home_score > 0 && away_score > 0;

  switch (market_type) {
    case '1X2':
      if (market_key === 'home' || market_key === '1') return homeWin ? 'won' : 'lost';
      if (market_key === 'draw' || market_key === 'X') return draw ? 'won' : 'lost';
      if (market_key === 'away' || market_key === '2') return awayWin ? 'won' : 'lost';
      break;
    case 'BTTS':
      if (market_key === 'bttsYes') return btts ? 'won' : 'lost';
      if (market_key === 'bttsNo') return !btts ? 'won' : 'lost';
      break;
    case 'O/U':
      if (market_key === 'over25') return totalGoals > 2.5 ? 'won' : 'lost';
      if (market_key === 'under25') return totalGoals < 2.5 ? 'won' : 'lost';
      if (market_key === 'over15') return totalGoals > 1.5 ? 'won' : 'lost';
      if (market_key === 'under15') return totalGoals < 1.5 ? 'won' : 'lost';
      if (market_key === 'over35') return totalGoals > 3.5 ? 'won' : 'lost';
      if (market_key === 'under35') return totalGoals < 3.5 ? 'won' : 'lost';
      break;
    case 'DC':
      if (market_key === 'doubleChanceHomeOrDraw') return (homeWin || draw) ? 'won' : 'lost';
      if (market_key === 'doubleChanceAwayOrDraw') return (awayWin || draw) ? 'won' : 'lost';
      if (market_key === 'doubleChanceHomeOrAway') return (homeWin || awayWin) ? 'won' : 'lost';
      break;
    case 'CS': {
      const match = market_key.match(/^cs(\d)(\d)$/);
      if (match) {
        const expectedHome = parseInt(match[1], 10);
        const expectedAway = parseInt(match[2], 10);
        return (home_score === expectedHome && away_score === expectedAway) ? 'won' : 'lost';
      }
      break;
    }
    case 'HT/FT':
      return 'pending';
  }

  return 'pending';
}

async function settleBetsForGame(gameId) {
  try {
    console.log(`\n🏆 [SETTLEMENT] Processing bets for game: ${gameId}`);

    const { data: selections, error: selectionsError } = await supabase
      .from('bet_selections')
      .select('*, bets!inner(id, user_id, stake, potential_win, status)')
      .eq('game_id', gameId);

    if (selectionsError) {
      console.error('❌ Error fetching selections:', selectionsError.message);
      return false;
    }

    if (!selections || selections.length === 0) {
      console.log('   ℹ️ No selections found for this game');
      return true;
    }

    const affectedBetIds = [...new Set(selections.map((selection) => selection.bet_id))];
    let settlementIncomplete = false;

    for (const betId of affectedBetIds) {
      const { data: bet, error: betError } = await supabase
        .from('bets')
        .select('id, bet_id, user_id, stake, potential_win, status')
        .eq('id', betId)
        .single();

      if (betError || !bet) {
        console.warn(`   ⚠️ Bet not found while settling ${betId}:`, betError?.message);
        settlementIncomplete = true;
        continue;
      }

      if (bet.status !== 'Open') continue;

      const { data: allSelections, error: allSelectionsError } = await supabase
        .from('bet_selections')
        .select('id, market_key, market_type, outcome, game_id, games:game_id(status, home_score, away_score)')
        .eq('bet_id', betId);

      if (allSelectionsError || !allSelections || allSelections.length === 0) {
        console.warn(`   ⚠️ Could not fetch all selections for bet ${betId}:`, allSelectionsError?.message);
        settlementIncomplete = true;
        continue;
      }

      let allGamesFinished = true;
      let allWon = true;
      let hasLost = false;
      const updatesToApply = [];

      for (const selection of allSelections) {
        const selectionGame = selection.games;
        const gameStatus = (selectionGame?.status || '').toLowerCase();
        let evaluatedOutcome = 'pending';

        if (gameStatus === 'finished') {
          evaluatedOutcome = evaluateSelectionOutcome(selection, selectionGame);
        } else {
          allGamesFinished = false;
        }

        if (selection.outcome !== evaluatedOutcome) {
          updatesToApply.push({ id: selection.id, outcome: evaluatedOutcome });
        }

        if (evaluatedOutcome === 'lost') {
          hasLost = true;
          allWon = false;
        } else if (evaluatedOutcome !== 'won') {
          allWon = false;
        }
      }

      for (const update of updatesToApply) {
        const { error: updateError } = await supabase
          .from('bet_selections')
          .update({ outcome: update.outcome, updated_at: new Date().toISOString() })
          .eq('id', update.id);

        if (updateError) {
          console.warn('   ⚠️ Error updating selection outcome:', updateError.message);
          settlementIncomplete = true;
        }
      }

      let newBetStatus = 'Open';
      if (hasLost) {
        newBetStatus = 'Lost';
      } else if (allGamesFinished && allWon) {
        newBetStatus = 'Won';
      }

      if (newBetStatus === 'Open' || newBetStatus === bet.status) continue;

      const amountWon = newBetStatus === 'Won' ? bet.potential_win : null;
      const betSettlementUpdate = {
        status: newBetStatus,
        amount_won: amountWon,
        settled_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      let { error: betUpdateError } = await supabase
        .from('bets')
        .update(betSettlementUpdate)
        .eq('id', betId);

      if (betUpdateError && `${betUpdateError.message || ''}`.includes('amount_won')) {
        const fallbackSettlementUpdate = { ...betSettlementUpdate };
        delete fallbackSettlementUpdate.amount_won;
        const fallbackResult = await supabase
          .from('bets')
          .update(fallbackSettlementUpdate)
          .eq('id', betId);
        betUpdateError = fallbackResult.error;
      }

      if (betUpdateError) {
        console.error('   ❌ Error updating bet status:', betUpdateError.message);
        settlementIncomplete = true;
        continue;
      }

      if (newBetStatus !== 'Won' || !amountWon) continue;
      if (!bet.user_id) {
        settlementIncomplete = true;
        continue;
      }

      let { data: user, error: userError } = await supabase
        .from('users')
        .select('winnings_balance, total_winnings, account_balance, phone_number')
        .eq('id', bet.user_id)
        .single();

      if (userError && `${userError.message || ''}`.includes('winnings_balance')) {
        const fallbackUserResult = await supabase
          .from('users')
          .select('total_winnings, account_balance, phone_number')
          .eq('id', bet.user_id)
          .single();
        user = fallbackUserResult.data;
        userError = fallbackUserResult.error;
      }

      if (!user || userError) {
        console.error('   ❌ Error fetching user:', userError?.message);
        settlementIncomplete = true;
        continue;
      }

      const currentWinningsBalance = parseFloat(user.winnings_balance ?? user.total_winnings ?? 0) || 0;
      const newWinningsBalance = currentWinningsBalance + parseFloat(amountWon);
      const newWinnings = (parseFloat(user.total_winnings) || 0) + parseFloat(amountWon);
      const newMainBalance = (parseFloat(user.account_balance) || 0) + parseFloat(amountWon);
      const userBalanceUpdate = {
        account_balance: newMainBalance,
        winnings_balance: newWinningsBalance,
        total_winnings: newWinnings,
        updated_at: new Date().toISOString(),
      };

      let { error: balanceError } = await supabase
        .from('users')
        .update(userBalanceUpdate)
        .eq('id', bet.user_id);

      if (balanceError && `${balanceError.message || ''}`.includes('winnings_balance')) {
        const fallbackUpdate = { ...userBalanceUpdate };
        delete fallbackUpdate.winnings_balance;
        const fallbackResult = await supabase
          .from('users')
          .update(fallbackUpdate)
          .eq('id', bet.user_id);
        balanceError = fallbackResult.error;
      }

      if (balanceError) {
        console.error('   ❌ Error updating user winnings:', balanceError.message);
        settlementIncomplete = true;
        continue;
      }

      await sendWonSmsWithFallback({
        userId: bet.user_id,
        directPhone: user.phone_number,
        betRef: bet.bet_id || bet.id,
        amountWon,
      });
    }

    console.log(`\n✅ Settlement processing complete for game ${gameId}`);
    return !settlementIncomplete;
  } catch (error) {
    console.error('❌ Settlement error:', error.message);
    return false;
  }
}

module.exports = {
  evaluateSelectionOutcome,
  settleBetsForGame,
  sendWonSmsWithFallback,
};
