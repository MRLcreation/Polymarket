export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      copy_queue: {
        Row: {
          asset_id: string | null
          claimed_at: string | null
          claimed_by: string | null
          completed_at: string | null
          created_at: string
          error: string | null
          id: string
          market_question: string | null
          market_slug: string | null
          payload: Json | null
          price: number | null
          side: string
          size: number
          source_address: string
          source_ts: string | null
          source_tx: string | null
          status: Database["public"]["Enums"]["copy_queue_status"]
          target_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          asset_id?: string | null
          claimed_at?: string | null
          claimed_by?: string | null
          completed_at?: string | null
          created_at?: string
          error?: string | null
          id?: string
          market_question?: string | null
          market_slug?: string | null
          payload?: Json | null
          price?: number | null
          side: string
          size: number
          source_address: string
          source_ts?: string | null
          source_tx?: string | null
          status?: Database["public"]["Enums"]["copy_queue_status"]
          target_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          asset_id?: string | null
          claimed_at?: string | null
          claimed_by?: string | null
          completed_at?: string | null
          created_at?: string
          error?: string | null
          id?: string
          market_question?: string | null
          market_slug?: string | null
          payload?: Json | null
          price?: number | null
          side?: string
          size?: number
          source_address?: string
          source_ts?: string | null
          source_tx?: string | null
          status?: Database["public"]["Enums"]["copy_queue_status"]
          target_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "copy_queue_target_id_fkey"
            columns: ["target_id"]
            isOneToOne: false
            referencedRelation: "copy_targets"
            referencedColumns: ["id"]
          },
        ]
      }
      copy_targets: {
        Row: {
          address: string
          created_at: string
          enabled: boolean
          id: string
          label: string | null
          last_polled_at: string | null
          last_tx_at: string | null
          max_notional: number | null
          size_scale: number | null
          source_address: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          address: string
          created_at?: string
          enabled?: boolean
          id?: string
          label?: string | null
          last_polled_at?: string | null
          last_tx_at?: string | null
          max_notional?: number | null
          size_scale?: number | null
          source_address?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          address?: string
          created_at?: string
          enabled?: boolean
          id?: string
          label?: string | null
          last_polled_at?: string | null
          last_tx_at?: string | null
          max_notional?: number | null
          size_scale?: number | null
          source_address?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      external_fills: {
        Row: {
          created_at: string
          fee: number
          filled_at: string
          id: string
          market_id: string
          market_question: string | null
          outcome: string
          price: number
          side: string
          size: number
          tx_hash: string | null
          user_id: string
          wallet_id: string
        }
        Insert: {
          created_at?: string
          fee?: number
          filled_at?: string
          id?: string
          market_id: string
          market_question?: string | null
          outcome: string
          price: number
          side: string
          size: number
          tx_hash?: string | null
          user_id: string
          wallet_id: string
        }
        Update: {
          created_at?: string
          fee?: number
          filled_at?: string
          id?: string
          market_id?: string
          market_question?: string | null
          outcome?: string
          price?: number
          side?: string
          size?: number
          tx_hash?: string | null
          user_id?: string
          wallet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "external_fills_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: false
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
      markets: {
        Row: {
          clob_token_id_no: string | null
          clob_token_id_yes: string | null
          condition_id: string | null
          created_at: string
          id: string
          last_synced_at: string | null
          midpoint: number
          name: string
          neg_risk: boolean
          reward_score: number
          rewards_daily_rate: number
          rewards_enabled: boolean
          rewards_max_spread: number
          rewards_min_size: number
          slug: string | null
          spread: number
          status: Database["public"]["Enums"]["market_status"]
          strategy: Database["public"]["Enums"]["strategy_mode"]
          updated_at: string
          volume_24h: number
        }
        Insert: {
          clob_token_id_no?: string | null
          clob_token_id_yes?: string | null
          condition_id?: string | null
          created_at?: string
          id?: string
          last_synced_at?: string | null
          midpoint: number
          name: string
          neg_risk?: boolean
          reward_score?: number
          rewards_daily_rate?: number
          rewards_enabled?: boolean
          rewards_max_spread?: number
          rewards_min_size?: number
          slug?: string | null
          spread: number
          status?: Database["public"]["Enums"]["market_status"]
          strategy?: Database["public"]["Enums"]["strategy_mode"]
          updated_at?: string
          volume_24h?: number
        }
        Update: {
          clob_token_id_no?: string | null
          clob_token_id_yes?: string | null
          condition_id?: string | null
          created_at?: string
          id?: string
          last_synced_at?: string | null
          midpoint?: number
          name?: string
          neg_risk?: boolean
          reward_score?: number
          rewards_daily_rate?: number
          rewards_enabled?: boolean
          rewards_max_spread?: number
          rewards_min_size?: number
          slug?: string | null
          spread?: number
          status?: Database["public"]["Enums"]["market_status"]
          strategy?: Database["public"]["Enums"]["strategy_mode"]
          updated_at?: string
          volume_24h?: number
        }
        Relationships: []
      }
      orders: {
        Row: {
          amount_usdc: number | null
          client_order_id: string | null
          created_at: string
          external_id: string | null
          filled: number
          id: string
          market_id: string
          outcome: string | null
          paper: boolean
          price: number
          side: Database["public"]["Enums"]["order_side"]
          size: number
          status: Database["public"]["Enums"]["order_status"]
          strategy: string | null
          token_id: string | null
          updated_at: string
          wallet_id: string
        }
        Insert: {
          amount_usdc?: number | null
          client_order_id?: string | null
          created_at?: string
          external_id?: string | null
          filled?: number
          id?: string
          market_id: string
          outcome?: string | null
          paper?: boolean
          price: number
          side: Database["public"]["Enums"]["order_side"]
          size: number
          status?: Database["public"]["Enums"]["order_status"]
          strategy?: string | null
          token_id?: string | null
          updated_at?: string
          wallet_id: string
        }
        Update: {
          amount_usdc?: number | null
          client_order_id?: string | null
          created_at?: string
          external_id?: string | null
          filled?: number
          id?: string
          market_id?: string
          outcome?: string | null
          paper?: boolean
          price?: number
          side?: Database["public"]["Enums"]["order_side"]
          size?: number
          status?: Database["public"]["Enums"]["order_status"]
          strategy?: string | null
          token_id?: string | null
          updated_at?: string
          wallet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "orders_market_id_fkey"
            columns: ["market_id"]
            isOneToOne: false
            referencedRelation: "markets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: false
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
      positions: {
        Row: {
          avg_price: number
          closed_at: string | null
          entry_time: string
          id: string
          last_mark: number | null
          last_mark_at: string | null
          market_id: string
          outcome: string | null
          quantity: number
          side: Database["public"]["Enums"]["order_side"]
          status: string
          strategy: string
          token_id: string | null
          updated_at: string
          wallet_id: string
        }
        Insert: {
          avg_price?: number
          closed_at?: string | null
          entry_time?: string
          id?: string
          last_mark?: number | null
          last_mark_at?: string | null
          market_id: string
          outcome?: string | null
          quantity?: number
          side: Database["public"]["Enums"]["order_side"]
          status?: string
          strategy?: string
          token_id?: string | null
          updated_at?: string
          wallet_id: string
        }
        Update: {
          avg_price?: number
          closed_at?: string | null
          entry_time?: string
          id?: string
          last_mark?: number | null
          last_mark_at?: string | null
          market_id?: string
          outcome?: string | null
          quantity?: number
          side?: Database["public"]["Enums"]["order_side"]
          status?: string
          strategy?: string
          token_id?: string | null
          updated_at?: string
          wallet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "positions_market_id_fkey"
            columns: ["market_id"]
            isOneToOne: false
            referencedRelation: "markets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "positions_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: false
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          display_name: string | null
          email: string | null
          id: string
          updated_at: string
          wallet_address: string | null
          wallet_chain_id: number | null
          wallet_verified_at: string | null
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          display_name?: string | null
          email?: string | null
          id: string
          updated_at?: string
          wallet_address?: string | null
          wallet_chain_id?: number | null
          wallet_verified_at?: string | null
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          display_name?: string | null
          email?: string | null
          id?: string
          updated_at?: string
          wallet_address?: string | null
          wallet_chain_id?: number | null
          wallet_verified_at?: string | null
        }
        Relationships: []
      }
      rewards: {
        Row: {
          claimed_at: string | null
          computed_at: string
          external_market_id: string | null
          id: string
          inv_score: number
          lambda: number
          loss: number
          market_id: string | null
          mid_score: number
          midpoint: number | null
          mode: string | null
          objective: number
          paper: boolean
          sigma: number
          size_score: number
          spread_score: number
          total: number
          wallet_id: string
        }
        Insert: {
          claimed_at?: string | null
          computed_at?: string
          external_market_id?: string | null
          id?: string
          inv_score: number
          lambda?: number
          loss?: number
          market_id?: string | null
          mid_score: number
          midpoint?: number | null
          mode?: string | null
          objective?: number
          paper?: boolean
          sigma?: number
          size_score: number
          spread_score: number
          total: number
          wallet_id: string
        }
        Update: {
          claimed_at?: string | null
          computed_at?: string
          external_market_id?: string | null
          id?: string
          inv_score?: number
          lambda?: number
          loss?: number
          market_id?: string | null
          mid_score?: number
          midpoint?: number | null
          mode?: string | null
          objective?: number
          paper?: boolean
          sigma?: number
          size_score?: number
          spread_score?: number
          total?: number
          wallet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "rewards_market_id_fkey"
            columns: ["market_id"]
            isOneToOne: false
            referencedRelation: "markets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rewards_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: false
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
      risk_events: {
        Row: {
          id: string
          message: string
          metadata: Json
          occurred_at: string
          severity: Database["public"]["Enums"]["risk_severity"]
          type: Database["public"]["Enums"]["risk_type"]
          wallet_id: string | null
        }
        Insert: {
          id?: string
          message: string
          metadata?: Json
          occurred_at?: string
          severity: Database["public"]["Enums"]["risk_severity"]
          type: Database["public"]["Enums"]["risk_type"]
          wallet_id?: string | null
        }
        Update: {
          id?: string
          message?: string
          metadata?: Json
          occurred_at?: string
          severity?: Database["public"]["Enums"]["risk_severity"]
          type?: Database["public"]["Enums"]["risk_type"]
          wallet_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "risk_events_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: false
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
      siwe_nonces: {
        Row: {
          consumed_at: string | null
          issued_at: string
          nonce: string
          user_id: string
        }
        Insert: {
          consumed_at?: string | null
          issued_at?: string
          nonce: string
          user_id: string
        }
        Update: {
          consumed_at?: string | null
          issued_at?: string
          nonce?: string
          user_id?: string
        }
        Relationships: []
      }
      strategy_settings: {
        Row: {
          close_after_secs: number | null
          daily_loss_limit: number
          deploy_fraction: number | null
          engine_running: boolean
          entry_fill_secs: number | null
          exposure_limit: number
          extreme_odds_override: boolean
          half_spread: number
          lambda_dir: number
          markets_per_tick: number | null
          max_inventory_usdc: number
          mode: Database["public"]["Enums"]["engine_mode"]
          order_cap: number
          q_ask: number
          q_bid: number
          q_min: number
          s_max: number
          stop_loss_bps: number
          take_profit_bps: number
          updated_at: string
          w_yes: number
          wallet_id: string
        }
        Insert: {
          close_after_secs?: number | null
          daily_loss_limit?: number
          deploy_fraction?: number | null
          engine_running?: boolean
          entry_fill_secs?: number | null
          exposure_limit?: number
          extreme_odds_override?: boolean
          half_spread?: number
          lambda_dir?: number
          markets_per_tick?: number | null
          max_inventory_usdc?: number
          mode?: Database["public"]["Enums"]["engine_mode"]
          order_cap?: number
          q_ask?: number
          q_bid?: number
          q_min?: number
          s_max?: number
          stop_loss_bps?: number
          take_profit_bps?: number
          updated_at?: string
          w_yes?: number
          wallet_id: string
        }
        Update: {
          close_after_secs?: number | null
          daily_loss_limit?: number
          deploy_fraction?: number | null
          engine_running?: boolean
          entry_fill_secs?: number | null
          exposure_limit?: number
          extreme_odds_override?: boolean
          half_spread?: number
          lambda_dir?: number
          markets_per_tick?: number | null
          max_inventory_usdc?: number
          mode?: Database["public"]["Enums"]["engine_mode"]
          order_cap?: number
          q_ask?: number
          q_bid?: number
          q_min?: number
          s_max?: number
          stop_loss_bps?: number
          take_profit_bps?: number
          updated_at?: string
          w_yes?: number
          wallet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "strategy_settings_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: true
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
      system_logs: {
        Row: {
          component: string
          created_at: string
          id: string
          level: Database["public"]["Enums"]["log_level"]
          message: string
          metadata: Json
        }
        Insert: {
          component: string
          created_at?: string
          id?: string
          level?: Database["public"]["Enums"]["log_level"]
          message: string
          metadata?: Json
        }
        Update: {
          component?: string
          created_at?: string
          id?: string
          level?: Database["public"]["Enums"]["log_level"]
          message?: string
          metadata?: Json
        }
        Relationships: []
      }
      trades: {
        Row: {
          created_at: string
          executed_at: string
          external_id: string | null
          fee_usdc: number
          id: string
          market_id: string
          order_id: string | null
          paper: boolean
          pnl: number
          price: number
          side: Database["public"]["Enums"]["order_side"]
          size: number
          token_id: string | null
          wallet_id: string
        }
        Insert: {
          created_at?: string
          executed_at?: string
          external_id?: string | null
          fee_usdc?: number
          id?: string
          market_id: string
          order_id?: string | null
          paper?: boolean
          pnl?: number
          price: number
          side: Database["public"]["Enums"]["order_side"]
          size: number
          token_id?: string | null
          wallet_id: string
        }
        Update: {
          created_at?: string
          executed_at?: string
          external_id?: string | null
          fee_usdc?: number
          id?: string
          market_id?: string
          order_id?: string | null
          paper?: boolean
          pnl?: number
          price?: number
          side?: Database["public"]["Enums"]["order_side"]
          size?: number
          token_id?: string | null
          wallet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "trades_market_id_fkey"
            columns: ["market_id"]
            isOneToOne: false
            referencedRelation: "markets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trades_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trades_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: false
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      wallet_activity: {
        Row: {
          action: string
          actor_id: string | null
          created_at: string
          details: Json
          id: string
          user_id: string
          wallet_id: string
        }
        Insert: {
          action: string
          actor_id?: string | null
          created_at?: string
          details?: Json
          id?: string
          user_id: string
          wallet_id: string
        }
        Update: {
          action?: string
          actor_id?: string | null
          created_at?: string
          details?: Json
          id?: string
          user_id?: string
          wallet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wallet_activity_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: false
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
      wallet_balances: {
        Row: {
          balance: number
          id: string
          token: string
          updated_at: string
          user_id: string
          wallet_id: string
        }
        Insert: {
          balance?: number
          id?: string
          token: string
          updated_at?: string
          user_id: string
          wallet_id: string
        }
        Update: {
          balance?: number
          id?: string
          token?: string
          updated_at?: string
          user_id?: string
          wallet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wallet_balances_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: false
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
      wallet_chain_state: {
        Row: {
          chain: string
          last_block: number
          updated_at: string
          wallet_id: string
        }
        Insert: {
          chain: string
          last_block?: number
          updated_at?: string
          wallet_id: string
        }
        Update: {
          chain?: string
          last_block?: number
          updated_at?: string
          wallet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wallet_chain_state_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: false
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
      wallet_transactions: {
        Row: {
          amount: number
          chain: string | null
          created_at: string
          from_address: string | null
          id: string
          log_index: number | null
          status: string
          to_address: string | null
          token: string
          tx_hash: string | null
          type: string
          user_id: string
          wallet_id: string
        }
        Insert: {
          amount: number
          chain?: string | null
          created_at?: string
          from_address?: string | null
          id?: string
          log_index?: number | null
          status?: string
          to_address?: string | null
          token?: string
          tx_hash?: string | null
          type: string
          user_id: string
          wallet_id: string
        }
        Update: {
          amount?: number
          chain?: string | null
          created_at?: string
          from_address?: string | null
          id?: string
          log_index?: number | null
          status?: string
          to_address?: string | null
          token?: string
          tx_hash?: string | null
          type?: string
          user_id?: string
          wallet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wallet_transactions_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: false
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
      wallets: {
        Row: {
          address: string
          api_status: Database["public"]["Enums"]["api_status"]
          balance: number
          balance_no: number
          balance_usdc: number
          balance_yes: number
          country: string | null
          created_at: string
          encrypted_private_key: string | null
          funder_address: string | null
          id: string
          label: string
          network: string
          paper_mode: boolean
          pnl_24h: number
          prng_seed: string | null
          proxy: string | null
          rewards_usdc: number
          role: Database["public"]["Enums"]["wallet_role"]
          rpc: string | null
          signature_type: number | null
          source: Database["public"]["Enums"]["wallet_source"]
          status: string
          updated_at: string
          user_id: string
          vps: string | null
        }
        Insert: {
          address: string
          api_status?: Database["public"]["Enums"]["api_status"]
          balance?: number
          balance_no?: number
          balance_usdc?: number
          balance_yes?: number
          country?: string | null
          created_at?: string
          encrypted_private_key?: string | null
          funder_address?: string | null
          id?: string
          label: string
          network?: string
          paper_mode?: boolean
          pnl_24h?: number
          prng_seed?: string | null
          proxy?: string | null
          rewards_usdc?: number
          role?: Database["public"]["Enums"]["wallet_role"]
          rpc?: string | null
          signature_type?: number | null
          source?: Database["public"]["Enums"]["wallet_source"]
          status?: string
          updated_at?: string
          user_id: string
          vps?: string | null
        }
        Update: {
          address?: string
          api_status?: Database["public"]["Enums"]["api_status"]
          balance?: number
          balance_no?: number
          balance_usdc?: number
          balance_yes?: number
          country?: string | null
          created_at?: string
          encrypted_private_key?: string | null
          funder_address?: string | null
          id?: string
          label?: string
          network?: string
          paper_mode?: boolean
          pnl_24h?: number
          prng_seed?: string | null
          proxy?: string | null
          rewards_usdc?: number
          role?: Database["public"]["Enums"]["wallet_role"]
          rpc?: string | null
          signature_type?: number | null
          source?: Database["public"]["Enums"]["wallet_source"]
          status?: string
          updated_at?: string
          user_id?: string
          vps?: string | null
        }
        Relationships: []
      }
      worker_heartbeats: {
        Row: {
          created_at: string
          errors_1h: number
          fills_1h: number
          host: string | null
          last_seen: string
          notes: string | null
          orders_placed_1h: number
          updated_at: string
          user_id: string
          version: string | null
          wallet_id: string
        }
        Insert: {
          created_at?: string
          errors_1h?: number
          fills_1h?: number
          host?: string | null
          last_seen?: string
          notes?: string | null
          orders_placed_1h?: number
          updated_at?: string
          user_id: string
          version?: string | null
          wallet_id: string
        }
        Update: {
          created_at?: string
          errors_1h?: number
          fills_1h?: number
          host?: string | null
          last_seen?: string
          notes?: string | null
          orders_placed_1h?: number
          updated_at?: string
          user_id?: string
          version?: string | null
          wallet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "worker_heartbeats_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: true
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      wallet_position_summary: {
        Row: {
          open_no_positions: number | null
          open_topics_count: number | null
          open_yes_positions: number | null
          total_no_shares: number | null
          total_yes_shares: number | null
          wallet_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "positions_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: false
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      add_wallet_balance: {
        Args: { _delta: number; _wallet_id: string }
        Returns: undefined
      }
      cancel_pending_order: {
        Args: { _order_id: string; _reason: string }
        Returns: undefined
      }
      confirm_wallet_tx: {
        Args: { _tx_hash: string; _tx_id: string }
        Returns: undefined
      }
      credit_onchain_deposit:
        | {
            Args: {
              _amount: number
              _chain: string
              _log_index: number
              _token: string
              _tx_hash: string
              _wallet_id: string
            }
            Returns: string
          }
        | {
            Args: {
              _amount: number
              _chain: string
              _from_address?: string
              _log_index: number
              _token: string
              _tx_hash: string
              _wallet_id: string
            }
            Returns: string
          }
      credit_unclaimed_rewards: { Args: never; Returns: number }
      ensure_my_paper_wallets: { Args: never; Returns: undefined }
      ensure_my_profile: { Args: never; Returns: undefined }
      fail_wallet_tx: {
        Args: { _reason: string; _tx_id: string }
        Returns: undefined
      }
      fill_trade_and_settle: {
        Args: {
          _external_trade_id: string
          _fee_usdc: number
          _new_filled: number
          _new_status: Database["public"]["Enums"]["order_status"]
          _order_id: string
          _price: number
          _side: Database["public"]["Enums"]["order_side"]
          _size: number
          _token_id: string
        }
        Returns: string
      }
      get_wallet_secrets: {
        Args: { _wallet_id: string }
        Returns: {
          prng_seed: string
          proxy: string
          rpc: string
          vps: string
        }[]
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      mark_positions: { Args: { _marks: Json }; Returns: number }
      seed_paper_wallets: { Args: { _user_id: string }; Returns: undefined }
    }
    Enums: {
      api_status: "Healthy" | "Degraded" | "Offline"
      app_role: "admin" | "trader" | "viewer"
      copy_queue_status: "pending" | "claimed" | "done" | "failed" | "cancelled"
      engine_mode: "delta_neutral" | "directional"
      log_level: "debug" | "info" | "warn" | "error"
      market_status: "Active" | "Paused" | "Cooldown"
      order_side: "BUY" | "SELL"
      order_status:
        | "Pending"
        | "Open"
        | "Filled"
        | "Cancelled"
        | "PartiallyFilled"
      risk_severity: "low" | "medium" | "high" | "critical"
      risk_type:
        | "daily_loss"
        | "exposure"
        | "inventory_drift"
        | "latency"
        | "connection"
        | "toxic_flow"
      strategy_mode: "Delta Neutral" | "Directional" | "Passive"
      wallet_role: "Maker" | "Taker" | "Cold"
      wallet_source: "generated" | "imported" | "watch_only"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      api_status: ["Healthy", "Degraded", "Offline"],
      app_role: ["admin", "trader", "viewer"],
      copy_queue_status: ["pending", "claimed", "done", "failed", "cancelled"],
      engine_mode: ["delta_neutral", "directional"],
      log_level: ["debug", "info", "warn", "error"],
      market_status: ["Active", "Paused", "Cooldown"],
      order_side: ["BUY", "SELL"],
      order_status: [
        "Pending",
        "Open",
        "Filled",
        "Cancelled",
        "PartiallyFilled",
      ],
      risk_severity: ["low", "medium", "high", "critical"],
      risk_type: [
        "daily_loss",
        "exposure",
        "inventory_drift",
        "latency",
        "connection",
        "toxic_flow",
      ],
      strategy_mode: ["Delta Neutral", "Directional", "Passive"],
      wallet_role: ["Maker", "Taker", "Cold"],
      wallet_source: ["generated", "imported", "watch_only"],
    },
  },
} as const
